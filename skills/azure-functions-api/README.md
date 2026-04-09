# Azure Functions Backend API (.NET 8 Isolated Worker)

A reference guide for building Azure Functions APIs using the .NET 8 Isolated Worker model with JWT authentication and Azure Blob Storage integration.

---

## Project Setup

```bash
func init api --dotnet-isolated --worker-runtime dotnet-isolated
cd api
dotnet add package Azure.Storage.Blobs
dotnet add package Azure.Identity
dotnet add package HttpMultipartParser
dotnet add package Microsoft.ApplicationInsights.WorkerService
dotnet add package System.IdentityModel.Tokens.Jwt
```

**Key files:**

| File | Purpose |
|------|---------|
| `Program.cs` | DI container, middleware registration |
| `host.json` | Function host configuration |
| `local.settings.json` | Local dev config (never commit) |
| `Functions/*.cs` | HTTP trigger functions (one per endpoint) |
| `Middleware/*.cs` | Custom middleware (auth, logging) |
| `Services/*.cs` | Business logic services |
| `Models/*.cs` | Data transfer objects |

---

## Program.cs — Dependency Injection

```csharp
var host = new HostBuilder()
    .ConfigureFunctionsWebApplication(worker =>
    {
        worker.UseMiddleware<AuthMiddleware>();
    })
    .ConfigureServices((context, services) =>
    {
        var config = context.Configuration;

        // Application Insights
        services.AddApplicationInsightsTelemetryWorkerService();
        services.ConfigureFunctionsApplicationInsights();

        // Blob Storage — Managed Identity in production, emulator locally
        var storageAccountName = config["StorageAccountName"];
        if (!string.IsNullOrEmpty(storageAccountName))
        {
            var blobUri = new Uri($"https://{storageAccountName}.blob.core.windows.net");
            services.AddSingleton(new BlobServiceClient(blobUri, new DefaultAzureCredential()));
        }
        else
        {
            services.AddSingleton(new BlobServiceClient("UseDevelopmentStorage=true"));
        }

        // Custom services
        services.AddSingleton<IBlobStorageService, BlobStorageService>();
        services.AddSingleton<UploadSessionManager>();
    })
    .Build();

host.Run();
```

### Key Design Decisions

1. **`DefaultAzureCredential`** — automatically uses Managed Identity in Azure, Azure CLI locally
2. **`AddSingleton`** for `BlobServiceClient` — thread-safe, one instance shared across functions
3. **Middleware pipeline** — auth runs before every function invocation
4. **Isolated Worker** — runs out-of-process (better for .NET 8, supports middleware)

---

## Configuration (`local.settings.json`)

```json
{
  "IsEncrypted": false,
  "Values": {
    "AzureWebJobsStorage": "UseDevelopmentStorage=true",
    "FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated",
    "StorageAccountName": "mystorageaccount",
    "AzureAd__TenantId": "<tenant-id>",
    "AzureAd__ClientId": "<client-id>",
    "AzureAd__Audience": "api://<client-id>"
  }
}
```

**Production:** Set these as Azure Function App → Configuration → Application Settings.
**Secrets:** Use Azure Key Vault references: `@Microsoft.KeyVault(SecretUri=https://...)`

> ⚠️ **Never commit `local.settings.json`** to source control — add to `.gitignore`.

---

## Authentication Middleware

```csharp
public class AuthMiddleware : IFunctionsWorkerMiddleware
{
    public async Task Invoke(FunctionContext context, FunctionExecutionDelegate next)
    {
        var httpReqData = await context.GetHttpRequestDataAsync();
        if (httpReqData == null) { await next(context); return; }

        // Development bypass
        var env = Environment.GetEnvironmentVariable("AZURE_FUNCTIONS_ENVIRONMENT");
        if (env == "Development")
        {
            context.Items["UserDisplayName"] = "Local Developer";
            await next(context);
            return;
        }

        // Extract Bearer token
        if (!httpReqData.Headers.TryGetValues("Authorization", out var authValues))
        {
            await Return401(httpReqData, context, "Authorization header required.");
            return;
        }

        var authHeader = authValues.FirstOrDefault() ?? "";
        if (!authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            await Return401(httpReqData, context, "Bearer token required.");
            return;
        }

        var token = authHeader["Bearer ".Length..];
        try
        {
            var handler = new JwtSecurityTokenHandler();
            var jwt = handler.ReadJwtToken(token);

            // Extract user identity
            var displayName = jwt.Claims.FirstOrDefault(c => c.Type == "name")?.Value
                ?? jwt.Claims.FirstOrDefault(c => c.Type == "preferred_username")?.Value
                ?? "Unknown";

            context.Items["UserDisplayName"] = displayName;
        }
        catch
        {
            await Return401(httpReqData, context, "Invalid token.");
            return;
        }

        await next(context);
    }

    private static async Task Return401(HttpRequestData req, FunctionContext ctx, string message)
    {
        var response = req.CreateResponse(HttpStatusCode.Unauthorized);
        await response.WriteAsJsonAsync(new { error = message });
        response.StatusCode = HttpStatusCode.Unauthorized;
        ctx.GetInvocationResult().Value = response;
    }
}
```

### Reading User Info in Functions

```csharp
// In any function:
var userName = context.Items.TryGetValue("UserDisplayName", out var name)
    ? name as string : "Unknown";
```

### Production Enhancement

For production, validate the JWT signature, audience, and issuer:

```csharp
// Use Microsoft.Identity.Web for full validation:
dotnet add package Microsoft.Identity.Web
```

---

## HTTP Trigger Patterns

### GET Endpoint (Query Parameters)

```csharp
[Function("ListDocuments")]
public async Task<HttpResponseData> Run(
    [HttpTrigger(AuthorizationLevel.Anonymous, "get", Route = "documents/list")]
    HttpRequestData req)
{
    var query = System.Web.HttpUtility.ParseQueryString(req.Url.Query);
    var entityName = query["entityName"];
    var recordId = query["recordId"];

    if (string.IsNullOrEmpty(entityName) || string.IsNullOrEmpty(recordId))
    {
        var badReq = req.CreateResponse(HttpStatusCode.BadRequest);
        await badReq.WriteAsJsonAsync(new { error = "entityName and recordId required." });
        return badReq;
    }

    var documents = await _blobService.ListDocumentsAsync(entityName, recordId);

    var response = req.CreateResponse(HttpStatusCode.OK);
    await response.WriteAsJsonAsync(new { Documents = documents });
    return response;
}
```

### POST Endpoint (JSON Body)

```csharp
[Function("UploadInitiate")]
public async Task<HttpResponseData> Run(
    [HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "documents/upload/initiate")]
    HttpRequestData req, FunctionContext context)
{
    var body = await req.ReadFromJsonAsync<InitiateRequest>();
    if (body == null || string.IsNullOrEmpty(body.FileName))
    {
        var badReq = req.CreateResponse(HttpStatusCode.BadRequest);
        await badReq.WriteAsJsonAsync(new { error = "Missing required fields." });
        return badReq;
    }

    var userName = context.Items["UserDisplayName"] as string;
    var session = _sessionManager.CreateSession(
        body.EntityName, body.RecordId, body.FileName,
        body.TotalSizeBytes, body.TotalChunks, userName);

    var response = req.CreateResponse(HttpStatusCode.OK);
    await response.WriteAsJsonAsync(new { session.UploadSessionId });
    return response;
}
```

### POST Endpoint (Multipart Form Data)

```csharp
[Function("UploadDocument")]
public async Task<HttpResponseData> Run(
    [HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "documents/upload")]
    HttpRequestData req, FunctionContext context)
{
    var contentType = req.Headers.GetValues("Content-Type").FirstOrDefault() ?? "";
    if (!contentType.Contains("multipart/form-data"))
    {
        var badReq = req.CreateResponse(HttpStatusCode.BadRequest);
        await badReq.WriteAsJsonAsync(new { error = "Content-Type must be multipart/form-data." });
        return badReq;
    }

    // Parse multipart body using HttpMultipartParser (binary-safe)
    var parser = await MultipartFormDataParser.ParseAsync(req.Body);
    var entityName = parser.GetParameterValue("entityName");
    var recordId = parser.GetParameterValue("recordId");
    var fileName = parser.GetParameterValue("fileName");
    var file = parser.Files.FirstOrDefault();

    var result = await _blobService.UploadDocumentAsync(
        entityName, recordId, fileName,
        file.Data, file.ContentType ?? "application/octet-stream", userName);

    var response = req.CreateResponse(HttpStatusCode.Created);
    await response.WriteAsJsonAsync(result);
    return response;
}
```

### GET Endpoint (Route Parameters)

```csharp
[Function("DownloadDocument")]
public async Task<HttpResponseData> Run(
    [HttpTrigger(AuthorizationLevel.Anonymous, "get", Route = "documents/download/{documentId}")]
    HttpRequestData req, string documentId)
{
    var result = await _blobService.DownloadDocumentAsync(documentId);
    if (result == null)
    {
        var notFound = req.CreateResponse(HttpStatusCode.NotFound);
        await notFound.WriteAsJsonAsync(new { error = "Document not found." });
        return notFound;
    }

    var (content, mimeType, fileName, contentLength) = result.Value;
    var response = req.CreateResponse(HttpStatusCode.OK);
    response.Headers.Add("Content-Type", mimeType);
    response.Headers.Add("Content-Disposition", $"attachment; filename=\"{fileName}\"");
    response.Headers.Add("Content-Length", contentLength.ToString());
    response.Body = content;
    return response;
}
```

---

## JSON Casing

Azure Functions Isolated Worker uses `System.Text.Json` which defaults to **PascalCase**:

```json
{ "Documents": [...], "DocumentId": "abc", "FileName": "test.pdf" }
```

**Frontend must handle both casings:**
```typescript
const docs = data.Documents || data.documents || [];
const id = doc.DocumentId || doc.documentId;
```

To force camelCase globally:
```csharp
services.Configure<JsonSerializerOptions>(options =>
{
    options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});
```

---

## Deployment

```bash
# Build and publish
cd api
func azure functionapp publish <function-app-name>
```

### CORS Configuration

In Azure Portal → Function App → API → CORS:
```
https://<org>.crm.dynamics.com
http://localhost:8181
```

---

## Testing with Azure CLI

```bash
# Get a token for the API
$env:PATH += ";C:\Program Files\Microsoft SDKs\Azure\CLI2\wbin"
$token = az account get-access-token --resource "api://<client-id>" --query accessToken -o tsv

# List documents
curl -H "Authorization: Bearer $token" "https://<api>.azurewebsites.net/api/documents/list?entityName=account&recordId=<guid>"

# Upload a file
curl -X POST -H "Authorization: Bearer $token" \
    -F "file=@test.pdf" -F "entityName=account" -F "recordId=<guid>" -F "fileName=test.pdf" \
    "https://<api>.azurewebsites.net/api/documents/upload"
```

---

## Gotchas & Lessons Learned

1. **`AuthorizationLevel.Anonymous`** — use middleware for auth, not function-level keys (more flexible)
2. **`DefaultAzureCredential`** — works everywhere (local CLI, Managed Identity, VS) — no connection strings needed
3. **Container names** — Azure Blob Storage doesn't allow underscores in container names (use hyphens)
4. **Multipart parsing** — Use `HttpMultipartParser` NuGet package for binary-safe multipart form-data parsing. Call `MultipartFormDataParser.ParseAsync(req.Body)` to extract fields and file streams. Never use `StreamReader` on multipart bodies — it corrupts binary content
5. **`context.Items`** — use for passing data from middleware to functions (like user identity)
6. **`local.settings.json`** — not deployed to Azure; set values in Application Settings instead
7. **CORS** — must be configured in Azure Portal, not in code
8. **Cold starts** — first request to a Function App may take 5-10 seconds; use Premium plan for always-warm
