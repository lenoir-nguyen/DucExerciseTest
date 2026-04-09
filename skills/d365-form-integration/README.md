# D365 Form Integration for PCF Controls

A reference guide for adding PCF (PowerApps Component Framework) controls to Dynamics 365 CE entity forms, including programmatic form XML manipulation, web resource deployment, and publishing.

---

## Overview

After deploying a PCF control with `pac pcf push`, you need to:
1. Add the control to an entity form (bind it to a field)
2. Publish the customizations
3. Verify the control renders on a live record

This can be done via the **Power Apps Maker Portal** (UI) or **Dataverse Web API** (programmatic).

---

## Method 1: Power Apps Maker Portal (UI)

### Navigate to the Form Editor

1. Go to `https://make.powerapps.com`
2. Select the correct **environment** in the top bar
3. Click **Tables** in the left sidebar
4. Find your table (e.g., **Account**) — click the row, then **Open**
5. Under **Data experiences**, click **Forms**
6. Find the **Main** form → click to select → click **Edit** in the command bar

### Add the PCF Control to a Field

1. Click the target field on the form canvas (e.g., a text field)
2. In the right properties panel, click **Components** or the **+** icon
3. Click **+ Get more components**
4. Select the **Code** tab
5. Search for your control: `<prefix>_<namespace>.<ControlName>`
6. Select it, configure property bindings, click **Done**

### Save and Publish

> ⚠️ **Save ≠ Publish.** Saving stores the form XML; Publishing makes it live.

1. Click **Save** (top toolbar)
2. Wait for confirmation
3. Click **Publish**
4. Wait for **"Published successfully"** banner

---

## Method 2: Dataverse Web API (Programmatic)

### Step 1: Find the Form

```powershell
$token = az account get-access-token --resource "https://<org>.crm.dynamics.com" --query accessToken -o tsv

# List all Account Main forms
$response = Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/systemforms?`$filter=objecttypecode eq 'account' and type eq 2&`$select=name,formid" `
    -Headers @{ Authorization = "Bearer $token" }

$response.value | ForEach-Object { "$($_.name) — $($_.formid)" }
```

Common form types:
| Type | Description |
|------|-------------|
| 2 | Main form |
| 5 | Mobile form |
| 6 | Quick View |
| 7 | Quick Create |

### Step 2: Get the Form XML

```powershell
$formId = "<form-guid>"
$form = Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/systemforms($formId)?`$select=formxml" `
    -Headers @{ Authorization = "Bearer $token" }

$formXml = $form.formxml
```

### Step 3: Modify the Form XML

The form XML needs two additions:

#### A. Add `uniqueid` to the existing field's `<control>` element

Find the field's `<control>` element and add a `uniqueid` attribute:

```xml
<!-- Before -->
<control id="tickersymbol" classid="{...}" datafieldname="tickersymbol" />

<!-- After -->
<control id="tickersymbol" classid="{...}" datafieldname="tickersymbol"
         uniqueid="{CF085179-2559-4741-BB50-013D33807FE1}" />
```

> Generate a new GUID for `uniqueid` if one doesn't exist.

#### B. Add `<controlDescription>` for the PCF control

Add a `<controlDescription>` block inside `<controlDescriptions>` (create the section if it doesn't exist):

```xml
<controlDescriptions>
  <controlDescription forControl="{CF085179-2559-4741-BB50-013D33807FE1}">
    <customControl name="<prefix>_<namespace>.<ControlName>"
                   formFactor="0">
      <parameters>
        <apiBaseUrl type="SingleLine.URL" static="true">https://my-api.azurewebsites.net</apiBaseUrl>
        <apiScope type="SingleLine.Text" static="true">api://client-id/access_as_user</apiScope>
      </parameters>
    </customControl>
    <customControl name="<prefix>_<namespace>.<ControlName>"
                   formFactor="1">
      <parameters><!-- same --></parameters>
    </customControl>
    <customControl name="<prefix>_<namespace>.<ControlName>"
                   formFactor="2">
      <parameters><!-- same --></parameters>
    </customControl>
  </controlDescription>
</controlDescriptions>
```

**Form factors:**
| Value | Device |
|-------|--------|
| 0 | Phone |
| 1 | Tablet |
| 2 | Web (desktop) |

**Control name format:** `<publisher_prefix>_<namespace>.<ControlName>`
- Example: `<prefix>_<Namespace>.<ControlName>` (e.g., `contoso_MyApp.DocumentManager`)

### Step 4: Update the Form

```powershell
$body = @{ formxml = $updatedFormXml } | ConvertTo-Json
Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/systemforms($formId)" `
    -Method PATCH `
    -Headers @{
        Authorization = "Bearer $token"
        "Content-Type" = "application/json"
        "OData-MaxVersion" = "4.0"
        "OData-Version" = "4.0"
    } `
    -Body $body
```

### Step 5: Publish

```powershell
Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/PublishAllXml" `
    -Method POST `
    -Headers @{
        Authorization = "Bearer $token"
        "Content-Type" = "application/json"
        "OData-MaxVersion" = "4.0"
        "OData-Version" = "4.0"
    }
```

---

## Web Resources

Web resources are static files (HTML, JS, CSS, images) deployed to D365. They're served from the same origin as D365, making them ideal for MSAL redirect pages.

### Create a Web Resource

```powershell
$html = Get-Content "auth_callback.html" -Raw
$base64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($html))

$response = Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/webresourceset" `
    -Method POST `
    -Headers @{
        Authorization = "Bearer $token"
        "Content-Type" = "application/json"
        "OData-MaxVersion" = "4.0"
        "OData-Version" = "4.0"
    } `
    -Body (@{
        name = "<prefix>_/auth_callback.html"
        displayname = "Auth Callback"
        description = "MSAL redirect bridge for PCF authentication"
        content = $base64
        webresourcetype = 1  # HTML
    } | ConvertTo-Json) `
    -ResponseHeadersVariable respHeaders

$webResId = ($respHeaders['OData-EntityId'] -replace '.*\((.+)\)', '$1')
```

### Web Resource Types

| Type | Code | Extension |
|------|------|-----------|
| HTML | 1 | .html |
| CSS | 2 | .css |
| JavaScript | 3 | .js |
| XML | 4 | .xml |
| PNG | 5 | .png |
| JPG | 6 | .jpg |
| GIF | 7 | .gif |
| Silverlight | 8 | .xap |
| XSL | 9 | .xsl |
| ICO | 10 | .ico |
| SVG | 11 | .svg |
| RESX | 12 | .resx |

### Update a Web Resource

```powershell
$body = @{ content = $newBase64Content } | ConvertTo-Json

Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/webresourceset($webResId)" `
    -Method PATCH `
    -Headers @{
        Authorization = "Bearer $token"
        "Content-Type" = "application/json"
        "OData-MaxVersion" = "4.0"
        "OData-Version" = "4.0"
    } `
    -Body $body
```

### Publish a Web Resource

```powershell
$publishBody = @{
    ParameterXml = "<importexportxml><webresources><webresource>{$webResId}</webresource></webresources></importexportxml>"
} | ConvertTo-Json

Invoke-RestMethod `
    -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/PublishXml" `
    -Method POST `
    -Headers @{
        Authorization = "Bearer $token"
        "Content-Type" = "application/json"
        "OData-MaxVersion" = "4.0"
        "OData-Version" = "4.0"
    } `
    -Body $publishBody
```

### Web Resource URL Format

```
https://<org>.crm.dynamics.com/WebResources/<prefix>_/<path>
```

Example: `https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html`

---

## Which Form Am I Seeing?

D365 can have multiple Main forms for an entity. The form displayed depends on:
1. **App-specific form order** — each model-driven app can set its own form order
2. **Security roles** — form access can be restricted by role
3. **Fallback forms** — if the preferred form is unavailable

### Identify the Active Form

In browser dev tools on the record page:
```javascript
// Get the current form name
Xrm.Page.ui.formSelector.getCurrentItem().getLabel()

// Get all available forms
Xrm.Page.ui.formSelector.items.forEach(f => console.log(f.getLabel(), f.getId()))
```

### Common Account Forms

| Form Name | Description |
|-----------|-------------|
| Account | Classic main form |
| Account for Interactive experience | UCI (Unified Client Interface) form |
| Sales Insights | Sales Hub default |

**Tip:** If your PCF control doesn't appear, you may have added it to the wrong form. Check which form is active and add the control to that one.

---

## Verification Checklist

After deploying and adding the PCF control:

- [ ] **Hard-refresh** the record page (`Ctrl+Shift+R`) — PCF bundles are cached aggressively
- [ ] Verify the correct form is displayed (check form selector)
- [ ] Confirm the control renders instead of the default text input
- [ ] Test functionality (upload, list, download)
- [ ] Check browser console for JavaScript errors
- [ ] Verify with `Xrm.Page.getAttribute("<field>").getValue()` that the bound field has the expected value

---

## Gotchas & Lessons Learned

1. **`forControl` must match `uniqueid`** — the `controlDescription.forControl` attribute must reference the `uniqueid` on the `<control>` element, NOT the field name
2. **Control name includes prefix** — `hsl_DucDemo.BlobDocumentControl`, not `DucDemo.BlobDocumentControl`
3. **All 3 form factors** — add `customControl` entries for formFactor 0, 1, and 2
4. **`<controlDescriptions>` section** — create it if it doesn't exist; insert before `</form>`
5. **Publishing is separate from saving** — changes aren't live until published
6. **Cache is aggressive** — always `Ctrl+Shift+R` after publishing
7. **Multiple Main forms** — add the control to ALL relevant Main forms (Account, Sales Insights, etc.)
8. **Web resources are same-origin** — hosted at `https://<org>.crm.dynamics.com/WebResources/...`
