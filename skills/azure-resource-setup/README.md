# Azure Resource Setup for PCF + Azure Functions + Blob Storage

A complete checklist of Azure resources, IAM roles, and App Registration settings required to connect a D365 PCF control to an Azure Functions API backed by Azure Blob Storage.

---

## Architecture Overview

```
┌─────────────────┐         ┌──────────────────┐         ┌─────────────────┐
│   D365 / PCF    │  MSAL   │  Azure Functions  │  Managed│  Azure Blob     │
│   Control       │ Bearer  │  API (.NET 8)     │ Identity│  Storage        │
│                 │ Token   │                   │         │                 │
│  MSAL.js v5     │────────▶│  AuthMiddleware   │────────▶│  Containers:    │
│  localStorage   │  HTTPS  │  BlobStorageService│ Default │  account/       │
│                 │         │                   │ Azure   │  contact/       │
└─────────────────┘         └──────────────────┘ Cred    │  upload-chunks/ │
                                                          └─────────────────┘
```

---

## Azure Resources Checklist

### 1. Resource Group

```bash
az group create --name <rg-name> --location <region>
```

### 2. Storage Account

```bash
az storage account create \
    --name <storage-name> \
    --resource-group <rg-name> \
    --location <region> \
    --sku Standard_LRS \
    --kind StorageV2
```

**Settings:**
- SKU: `Standard_LRS` (locally redundant) for dev; `Standard_GRS` for production
- Kind: `StorageV2` (general-purpose v2)
- No public blob access needed (API mediates all access)

### 3. Azure Function App

```bash
# Create App Service Plan (optional — Consumption plan is default)
az functionapp create \
    --name <function-app-name> \
    --resource-group <rg-name> \
    --storage-account <storage-name> \
    --consumption-plan-location <region> \
    --runtime dotnet-isolated \
    --runtime-version 8 \
    --functions-version 4 \
    --os-type Linux
```

**Required Settings (Application Settings):**

| Setting | Value | Purpose |
|---------|-------|---------|
| `FUNCTIONS_WORKER_RUNTIME` | `dotnet-isolated` | Runtime |
| `StorageAccountName` | `<storage-name>` | Blob storage target |
| `AzureAd__TenantId` | `<tenant-id>` | JWT validation |
| `AzureAd__ClientId` | `<client-id>` | JWT validation |
| `AzureAd__Audience` | `api://<client-id>` | JWT validation |

### 4. App Registration (Entra ID / Azure AD)

```bash
az ad app create --display-name "<app-reg-name>"
```

---

## App Registration Configuration

### A. Basic Settings

| Setting | Value |
|---------|-------|
| Display Name | `<your-app-name>` |
| Supported Account Types | Single tenant (this org only) |
| `isFallbackPublicClient` | `true` — required for MSAL.js SPA flows |

```bash
az ad app update --id <client-id> --is-fallback-public-client true
```

### B. SPA Redirect URIs

Register these under **Authentication → Platform configurations → Single-page application**:

```
https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html   ← D365 (production)
https://<org>.crm.dynamics.com                                              ← Fallback
https://<org>.crm.dynamics.com/main.aspx                                    ← Fallback
http://localhost:8181                                                        ← PCF test harness
```

```bash
# Via Graph API (to set all at once)
az rest --method PATCH \
    --url "https://graph.microsoft.com/v1.0/applications/<object-id>" \
    --body '{"spa":{"redirectUris":["https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html","http://localhost:8181"]}}' \
    --headers "Content-Type=application/json"
```

### C. Implicit Grant Settings

| Setting | Value |
|---------|-------|
| Access tokens | `false` (not needed — using auth code + PKCE) |
| ID tokens | `true` (some MSAL flows need this) |

```bash
az ad app update --id <client-id> --enable-id-token-issuance true
```

### D. API Scope (Expose an API)

1. Set **Application ID URI**: `api://<client-id>`
2. Add scope:
   - Name: `access_as_user`
   - Who can consent: Admins and users
   - Display name: "Access as user"
   - State: Enabled

The full scope string: `api://<client-id>/access_as_user`

### E. Pre-Authorized Applications

**This is the key to avoiding admin consent requirements.** Pre-authorize the client app (same app registration) for its own API scope:

```bash
az rest --method PATCH \
    --url "https://graph.microsoft.com/v1.0/applications/<object-id>" \
    --body '{
        "api": {
            "preAuthorizedApplications": [
                {
                    "appId": "<client-id>",
                    "delegatedPermissionIds": ["<scope-id>"]
                },
                {
                    "appId": "04b07795-8ddb-461a-bbee-02f9e1bf7b46",
                    "delegatedPermissionIds": ["<scope-id>"]
                }
            ]
        }
    }' \
    --headers "Content-Type=application/json"
```

> The second entry (`04b07795-...`) is Azure CLI's well-known app ID — pre-authorizing it lets you test with `az account get-access-token`.

### F. API Permissions

Under **API permissions**, ensure:
- `<your-app> / access_as_user` — Delegated

If admin consent button is available, click **Grant admin consent**. If not, pre-authorization (step E) bypasses this requirement.

---

## IAM Role Assignments

### Function App → Storage Account

The Function App needs a **System-assigned Managed Identity** with the **Storage Blob Data Contributor** role:

```bash
# Enable managed identity
az functionapp identity assign --name <function-app-name> --resource-group <rg-name>

# Get the principal ID
$principalId = az functionapp identity show --name <function-app-name> --resource-group <rg-name> --query principalId -o tsv

# Assign Storage Blob Data Contributor
az role assignment create \
    --assignee $principalId \
    --role "Storage Blob Data Contributor" \
    --scope "/subscriptions/<sub-id>/resourceGroups/<rg-name>/providers/Microsoft.Storage/storageAccounts/<storage-name>"
```

### Verify

```bash
az role assignment list --assignee $principalId --scope "/subscriptions/<sub-id>/..." -o table
```

---

## CORS Configuration

In Azure Portal → Function App → API → CORS, add:

```
https://<org>.crm.dynamics.com
http://localhost:8181
```

Or via CLI:
```bash
az functionapp cors add --name <function-app-name> --resource-group <rg-name> \
    --allowed-origins "https://<org>.crm.dynamics.com" "http://localhost:8181"
```

---

## Information to Collect

After creating all resources, record these values:

| Value | Where to Find | Used By |
|-------|---------------|---------|
| Tenant ID | Azure AD → Overview | MSAL config, API config |
| Client ID | App Registration → Overview | MSAL config, API config |
| Object ID | App Registration → Overview | Graph API calls |
| Scope ID | App Registration → Expose an API → scope GUID | Pre-authorization |
| API Scope URI | `api://<client-id>/access_as_user` | MSAL `scopes` parameter |
| Function App URL | Function App → Overview | PCF `apiBaseUrl` property |
| Function App Name | Function App → Overview | `func publish` command |
| Storage Account Name | Storage Account → Overview | API `StorageAccountName` setting |
| Managed Identity Principal ID | Function App → Identity | IAM role assignment |
| D365 Environment URL | `https://<org>.crm.dynamics.com` | Redirect URI, CORS |
| Publisher Prefix | Power Platform → Solutions | `pac pcf push --publisher-prefix` |

---

## Deployment Steps (Quick Reference)

```bash
# 1. Deploy API
cd api
func azure functionapp publish <function-app-name>

# 2. Deploy PCF control
cd src
pac pcf push --publisher-prefix <prefix>

# 3. Create web resource for auth callback
# (See msal-auth-d365 skill for details)

# 4. Test with Azure CLI
$token = az account get-access-token --resource "api://<client-id>" --query accessToken -o tsv
curl -H "Authorization: Bearer $token" "https://<api>.azurewebsites.net/api/documents/list?entityName=account&recordId=<guid>"
```

---

## Troubleshooting

| Symptom | Check |
|---------|-------|
| 401 Unauthorized from API | Token audience matches `AzureAd__Audience` setting |
| 403 from Blob Storage | Managed Identity has `Storage Blob Data Contributor` role |
| CORS error in browser | Function App CORS includes D365 origin |
| MSAL `consent_required` | App is pre-authorized (step E above) |
| MSAL `timed_out` | Web resource redirect bridge is deployed and registered |
| Container name error | No underscores in container names |
| `DefaultAzureCredential` fails locally | Run `az login` first |
