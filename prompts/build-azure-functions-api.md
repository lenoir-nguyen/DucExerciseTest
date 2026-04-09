# Prompt: Build an Azure Functions Backend API for Document Management

> **Usage:** Give this prompt to an AI coding agent along with the skills in `skills/` and the spec in `docs/spec/pcf-blob-requirements-summary.md`. The agent should be able to build the entire Azure Functions API from scratch.

---

## Task

Build a .NET 8 Azure Functions API (isolated worker model) that serves as the middleware between a PCF control (running in Dynamics 365) and Azure Blob Storage. The API handles document listing, uploading (single and chunked), and downloading.

## Specification

Read the API Schemas section of the spec at `docs/spec/pcf-blob-requirements-summary.md`. It defines all endpoints, request/response formats, and error handling requirements.

## Skills to Reference

Load these skills from the `skills/` folder:

1. **`skills/azure-functions-api/`** — How to scaffold, structure, configure DI, implement auth middleware, and handle HTTP triggers in .NET 8 isolated worker
2. **`skills/azure-blob-storage/`** — Container naming, blob paths, documentId encoding, single/chunked upload patterns, range downloads, content type mapping
3. **`skills/azure-resource-setup/`** — What Azure resources are needed, IAM roles, managed identity configuration

## What to Build

### Project Setup
```bash
mkdir api && cd api
func init --worker-runtime dotnet-isolated --target-framework net8.0
```

Add NuGet packages:
```bash
dotnet add package Azure.Storage.Blobs --version 12.21.2
dotnet add package Azure.Identity --version 1.13.1
dotnet add package HttpMultipartParser --version 8.4.0
dotnet add package Microsoft.Identity.Web --version 3.2.2
dotnet add package Microsoft.ApplicationInsights.WorkerService --version 2.22.0
dotnet add package Microsoft.Azure.Functions.Worker.ApplicationInsights --version 1.4.0
```

### Architecture

```
api/
├── BlobDocumentApi.csproj          # Project file
├── Program.cs                      # Host builder, DI, middleware registration
├── host.json                       # CORS, route prefix, App Insights
├── local.settings.json             # Dev configuration (NOT deployed)
├── Functions/
│   ├── ListDocuments.cs            # GET /api/documents/list
│   ├── UploadDocument.cs           # POST /api/documents/upload (single)
│   ├── UploadInitiate.cs           # POST /api/documents/upload/initiate
│   ├── UploadChunk.cs              # POST /api/documents/upload/chunk
│   ├── UploadCommit.cs             # POST /api/documents/upload/commit
│   ├── UploadSessionStatus.cs      # GET /api/documents/upload/session/{id}
│   └── DownloadDocument.cs         # GET /api/documents/download/{id}
├── Services/
│   ├── IBlobStorageService.cs      # Interface
│   ├── BlobStorageService.cs       # Blob operations implementation
│   └── UploadSessionManager.cs     # In-memory chunked upload sessions
├── Models/
│   ├── DocumentItem.cs             # Document metadata DTO
│   ├── UploadSession.cs            # Chunked upload session state
│   └── ApiModels.cs                # Request/response DTOs
└── Middleware/
    └── AuthMiddleware.cs           # Bearer token validation
```

### Program.cs — Dependency Injection

```csharp
var host = new HostBuilder()
    .ConfigureFunctionsWorkerDefaults(worker =>
    {
        worker.UseMiddleware<AuthMiddleware>();
    })
    .ConfigureServices((context, services) =>
    {
        services.AddApplicationInsightsTelemetryWorkerService();
        services.ConfigureFunctionsApplicationInsights();

        // Blob Storage: Managed Identity in production, Azurite locally
        var storageAccountName = context.Configuration["StorageAccountName"] ?? "";
        if (!string.IsNullOrEmpty(storageAccountName))
        {
            var blobUri = new Uri($"https://{storageAccountName}.blob.core.windows.net");
            services.AddSingleton(new BlobServiceClient(blobUri, new DefaultAzureCredential()));
        }
        else
        {
            services.AddSingleton(new BlobServiceClient("UseDevelopmentStorage=true"));
        }

        services.AddSingleton<IBlobStorageService, BlobStorageService>();
        services.AddSingleton<UploadSessionManager>();
    })
    .Build();

host.Run();
```

### Authentication Middleware

**File:** `Middleware/AuthMiddleware.cs`

Implements `IFunctionsWorkerMiddleware`:

1. **Development mode** (`AZURE_FUNCTIONS_ENVIRONMENT == "Development"`): Skip auth, set `context.Items["UserDisplayName"] = "Local Developer"`
2. **Production**: Validate `Authorization: Bearer {token}` header
   - Extract token: `authHeader["Bearer ".Length..]`
   - Parse JWT: `new JwtSecurityTokenHandler().ReadJwtToken(token)` (requires `System.IdentityModel.Tokens.Jwt`)
   - Extract claim: `name` → fallback to `preferred_username` → fallback to `"Unknown"`
   - Store in `context.Items["UserDisplayName"]`
   - Return 401 if missing, invalid format, or parse fails
3. All functions use `AuthorizationLevel.Anonymous` — auth is handled by middleware

**Critical pattern — status code after WriteAsJsonAsync:**
```csharp
var response = httpReqData.CreateResponse(HttpStatusCode.Unauthorized);
await response.WriteAsJsonAsync(new { error = "Authorization header is required." });
response.StatusCode = HttpStatusCode.Unauthorized; // MUST re-assign after WriteAsJsonAsync
context.GetInvocationResult().Value = response;
return;
```

> ⚠️ This middleware does basic JWT parsing only — NOT production-grade validation. For production, use `Microsoft.Identity.Web` to validate signature, issuer, and audience.

### Models

**File:** `Models/DocumentItem.cs` — Contains all DTOs:

```csharp
// Document metadata (returned by list/upload endpoints)
DocumentItem { DocumentId, FileName, FileExtension, FileSizeBytes (long), ContentType, UploadedOn (ISO 8601 string), UploadedBy (nullable) }

// Response wrappers
ListDocumentsResponse { Documents: List<DocumentItem> }
UploadResponse { DocumentId, FileName, FileSizeBytes (long), UploadedOn }

// Chunked upload models
InitiateUploadRequest { EntityName, RecordId, FileName, TotalSizeBytes (long), TotalChunks (int) }
InitiateUploadResponse { UploadSessionId }
ChunkReceivedResponse { Received: bool = true }
CommitUploadRequest { UploadSessionId }
UploadSessionStatusResponse { UploadSessionId, LastCommittedChunkIndex (int), TotalChunks (int), Status (string: "active"/"committed"/"expired") }
```

**File:** `Models/UploadSession.cs` — Chunked upload session state:
```csharp
UploadSession {
    SessionId (GUID string), EntityName, RecordId, FileName,
    TotalSizeBytes (long), TotalChunks (int),
    ReceivedChunks (HashSet<int>), CreatedAt (DateTime.UtcNow), UploadedBy (nullable),
    LastCommittedChunkIndex => ReceivedChunks.Count == 0 ? -1 : ReceivedChunks.Max()  // computed
}
```

### Upload Session Manager

**File:** `Services/UploadSessionManager.cs`

In-memory session store using `ConcurrentDictionary<string, UploadSession>`:
- `CreateSession(entityName, recordId, fileName, totalSizeBytes, totalChunks, uploadedBy)` → creates session with `Guid.NewGuid()` ID
- `GetSession(sessionId)` → returns `UploadSession` or `null`
- `MarkChunkReceived(sessionId, chunkIndex)` → adds to `session.ReceivedChunks` HashSet
- `RemoveSession(sessionId)` → removes from dictionary

> **Note:** Sessions are in-memory only — app restart loses all incomplete uploads. For production, use Redis or persistent storage.

### Blob Storage Service Interface

**File:** `Services/IBlobStorageService.cs`

```csharp
interface IBlobStorageService {
    ListDocumentsAsync(entityName, recordId, folderId?) → List<DocumentItem>
    UploadDocumentAsync(entityName, recordId, fileName, content: Stream, contentType, uploadedBy?) → UploadResponse
    UploadChunkAsync(sessionId, chunkIndex, content: Stream) → void
    CommitChunksAsync(session: UploadSession) → UploadResponse
    DownloadDocumentAsync(documentId) → (Stream, ContentType, FileName, ContentLength)? 
    DownloadDocumentRangeAsync(documentId, rangeStart, rangeEnd) → (Stream, ContentType, FileName, TotalLength, RangeStart, RangeEnd)?
}
```

### Blob Storage Service

#### Container & Path Conventions
- Container name = entity logical name (lowercase): `account`, `contact`, etc.
- Blob path = `{recordId}/{fileName}`: `a1b2c3d4-e5f6.../Contract.pdf`
- Chunk temp container = `upload-chunks`
- Chunk blob path = `{sessionId}/{000000}` (6-digit zero-padded index)
- Containers auto-created on first use (`CreateIfNotExistsAsync()`)

#### Document ID Encoding
- `documentId` = URL-safe Base64 of `{containerName}|{blobPath}`
- Encode: UTF-8 → Base64 → replace `+` with `-`, `/` with `_`, trim `=`
- Decode: reverse the replacements, add padding, Base64 → UTF-8 → split on `|`

#### Content Type Mapping
Map file extensions to MIME types:
- `.pdf` → `application/pdf`
- `.doc` → `application/msword`
- `.docx` → `application/vnd.openxmlformats-officedocument.wordprocessingml.document`
- `.xls` → `application/vnd.ms-excel`
- `.xlsx` → `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
- `.png` → `image/png`
- `.jpg`/`.jpeg` → `image/jpeg`
- `.gif` → `image/gif`
- `.webp` → `image/webp`
- Default → `application/octet-stream`

### API Endpoints

#### 1. List Documents
- **Route**: `GET /api/documents/list?entityName={e}&recordId={r}&folderId={f}`
- **Validation**: entityName and recordId required (return 400 if missing)
- **Logic**: Get container for entityName → list blobs with prefix `{recordId}/` → map to DocumentItem array
- **Response 200**: `{ "documents": [{ documentId, fileName, fileExtension, fileSizeBytes, contentType, uploadedOn, uploadedBy }] }`
- **If container doesn't exist**: return empty list (not an error)

#### 2. Single Upload
- **Route**: `POST /api/documents/upload`
- **Content-Type**: `multipart/form-data`
- **Fields**: `file` (binary), `entityName`, `recordId`, `fileName`
- **Parsing**: Use `HttpMultipartParser` — call `MultipartFormDataParser.ParseAsync(req.Body)` for binary-safe parsing. Extract fields with `parser.GetParameterValue()` and file with `parser.Files.FirstOrDefault()`. **Never use `StreamReader` on multipart bodies — it corrupts binary files.**
- **Logic**: Upload `file.Data` stream to `{entityName}/{recordId}/{fileName}` with metadata `{ uploadedBy }`
- **Response 201**: `{ documentId, fileName, fileSizeBytes, uploadedOn }`

#### 3. Chunked Upload — Initiate
- **Route**: `POST /api/documents/upload/initiate`
- **Body (JSON)**: `{ entityName, recordId, fileName, totalSizeBytes, totalChunks }`
- **Logic**: Create UploadSession in memory, return session ID
- **Response 200**: `{ uploadSessionId }`

#### 4. Chunked Upload — Upload Chunk
- **Route**: `POST /api/documents/upload/chunk`
- **Content-Type**: `multipart/form-data` (fields may also arrive as query params — support both)
- **Fields**: `uploadSessionId`, `chunkIndex`, `chunk` (binary)
- **Parsing**: Use `MultipartFormDataParser.ParseAsync(req.Body)` to extract `uploadSessionId` and `chunkIndex` from form fields, with query parameter fallback. Get chunk binary from `parser.Files.FirstOrDefault()`.
- **Validation**: Session must exist, chunk data must be present
- **Logic**: Upload chunk blob to `upload-chunks/{sessionId}/{chunkIndex:D6}`, mark received
- **Response 200**: `{ received: true }`

#### 5. Chunked Upload — Commit
- **Route**: `POST /api/documents/upload/commit`
- **Body (JSON)**: `{ uploadSessionId }`
- **Validation**: Session must exist, all chunks must be received
- **Logic**:
  1. Open each chunk blob sequentially (0 to totalChunks-1)
  2. Copy all chunks into a single MemoryStream
  3. Upload assembled stream to target container: `{entityName}/{recordId}/{fileName}`
  4. Delete all chunk temp blobs
  5. Remove session from memory
- **Response 201**: `{ documentId, fileName, fileSizeBytes, uploadedOn }`

#### 6. Chunked Upload — Session Status
- **Route**: `GET /api/documents/upload/session/{uploadSessionId}`
- **Logic**: Look up session, return status
- **Response 200**: `{ uploadSessionId, lastCommittedChunkIndex, totalChunks, status: "active" }`
- **Response 404**: `{ error: "Upload session not found." }`

#### 7. Download Document
- **Route**: `GET /api/documents/download/{documentId}`
- **Logic**: Decode documentId → get container + blob path → check exists → stream
- **Headers**: `Content-Disposition: attachment; filename="{name}"`, `Content-Type`, `Content-Length`, `Accept-Ranges: bytes`
- **Range support**: If `Range` header present, return 206 Partial Content with the requested byte range
- **Response 200/206**: raw file stream
- **Response 404**: `{ error: "Document not found." }`

### Configuration Files

#### host.json
```json
{
  "version": "2.0",
  "logging": {
    "applicationInsights": {
      "samplingSettings": { "isEnabled": true, "excludedTypes": "Request" }
    }
  },
  "extensions": {
    "http": {
      "routePrefix": "api"
    }
  },
  "Host": {
    "CORS": "<D365-org-url>,http://localhost:8181,<production-api-url>",
    "CORSCredentials": true
  }
}
```

> ⚠️ Use `Host.CORS` and `Host.CORSCredentials` — NOT `extensions.http.customHeaders`. The `customHeaders` approach does not work for CORS in Azure Functions isolated worker.

#### local.settings.json
```json
{
  "IsEncrypted": false,
  "Values": {
    "AzureWebJobsStorage": "UseDevelopmentStorage=true",
    "FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated",
    "StorageAccountName": "<your-storage-account-name>",
    "AzureAd__TenantId": "<your-tenant-id>",
    "AzureAd__ClientId": "<your-client-id>",
    "AzureAd__Audience": "api://<your-client-id>"
  }
}
```

> ⚠️ **Double Underscores**: Use `AzureAd__TenantId` (double `__`), NOT `AzureAdTenantId`. This is the .NET convention for nested configuration binding. Using single underscores or no separator causes silent config failures.

### Key Gotchas (from our experience)

1. **`WriteAsJsonAsync` resets status code to 200** — After calling `response.WriteAsJsonAsync(body)`, always re-assign `response.StatusCode` to the intended value. Apply this pattern in EVERY function that returns non-200:
   ```csharp
   var response = req.CreateResponse(HttpStatusCode.Created);
   await response.WriteAsJsonAsync(result);
   response.StatusCode = HttpStatusCode.Created;  // Re-assign!
   return response;
   ```

2. **AZFW0014 warning** — Don't include `Microsoft.Azure.Functions.Worker.Extensions.Http.AspNetCore` in isolated worker projects. It conflicts with the standard HTTP extension.

3. **Multipart form parsing** — Use `HttpMultipartParser` v8.4.0 NuGet package (`MultipartFormDataParser.ParseAsync(req.Body)`). It provides binary-safe parsing with `parser.GetParameterValue()` for fields and `parser.Files` for file streams. **Critical**: Never use `StreamReader.ReadToEndAsync()` on multipart bodies — it interprets binary bytes as UTF-8, permanently corrupting binary files (DOCX, XLSX, images, etc.).

4. **Container names must be lowercase** — Azure Blob Storage requires container names to be lowercase, 3-63 chars, only letters/numbers/hyphens. Always `.ToLowerInvariant()` the entity name.

5. **DefaultAzureCredential needs Managed Identity** — In Azure, the Function App's system-assigned managed identity must have "Storage Blob Data Contributor" role on the storage account.

6. **CORS in Azure Functions** — Configure CORS in both `host.json` (for local dev) AND Azure Portal → Function App → CORS (for production). They're separate configurations.

7. **Chunked upload assembly uses MemoryStream** — For very large files (hundreds of MB), this may cause memory pressure. For production, consider streaming directly between blobs or using Block Blob commit.

### Build & Test

```bash
cd api
dotnet build            # Should complete with 0 errors
func start              # Start locally at http://localhost:7071

# Test endpoints:
curl "http://localhost:7071/api/documents/list?entityName=account&recordId=test-guid"
curl -X POST http://localhost:7071/api/documents/upload/initiate \
  -H "Content-Type: application/json" \
  -d '{"entityName":"account","recordId":"test","fileName":"test.pdf","totalSizeBytes":1000,"totalChunks":1}'
```

### Deployment

```bash
cd api
func azure functionapp publish <function-app-name>
```

After deploying, configure these Application Settings in Azure Portal (note double underscores):
- `StorageAccountName`
- `AzureAd__TenantId`
- `AzureAd__ClientId`
- `AzureAd__Audience`

And ensure the Function App's managed identity has "Storage Blob Data Contributor" role on the storage account.

## Acceptance Criteria

- [ ] `dotnet build` completes with 0 errors
- [ ] `func start` launches all 7 functions successfully
- [ ] `GET /api/documents/list` returns 400 for missing params, 200 with documents array for valid params
- [ ] `POST /api/documents/upload` accepts multipart form data and returns 201
- [ ] `POST /api/documents/upload/initiate` creates session and returns uploadSessionId
- [ ] `POST /api/documents/upload/chunk` stores chunk and returns `{ received: true }`
- [ ] `POST /api/documents/upload/commit` assembles chunks, returns 201, cleans up temps
- [ ] `GET /api/documents/upload/session/{id}` returns session status or 404
- [ ] `GET /api/documents/download/{documentId}` streams file with correct headers
- [ ] Range header support returns 206 Partial Content
- [ ] Auth middleware returns 401 for missing/invalid tokens in production mode
- [ ] Auth middleware bypasses validation in Development mode
- [ ] CORS allows the D365 organization URL
- [ ] Deploys successfully to Azure: `func azure functionapp publish <app-name>`
