# Backend API Plan — Azure Functions (.NET 8)

## Problem

The PCF control (`DucDemo.BlobDocumentControl`) deployed to the Sales Trial environment calls a backend API for document list, upload (single + chunked), and download. That API does not exist yet. Build it as an **Azure Functions** project in C# / .NET, located at `api/` in this repo, backed by **Azure Blob Storage** using `DefaultAzureCredential`.

## Spec Reference

`docs/spec/pcf-blob-requirements-summary.md` — API Schemas section (lines 222–366)

## Technology Decisions

| Decision | Choice |
|----------|--------|
| Runtime | .NET 8 (isolated worker) Azure Functions |
| Auth (inbound) | Azure AD / Entra ID Bearer token validation (Microsoft.Identity.Web) |
| Auth (to Blob Storage) | Azure.Identity `DefaultAzureCredential` (no connection strings) |
| Blob SDK | Azure.Storage.Blobs |
| Project location | `api/` folder in this repo |
| Chunked upload state | In-memory dictionary (suitable for single-instance; swap to Table Storage for scale) |

---

## Phase 1: Scaffold & Configure

### api-scaffold — Create Azure Functions project
- `mkdir api && cd api`
- `func init --worker-runtime dotnet-isolated --target-framework net8.0`
- Add NuGet packages:
  - `Azure.Storage.Blobs`
  - `Azure.Identity`
  - `Microsoft.Identity.Web` (for token validation)
  - `Microsoft.Azure.Functions.Worker.Extensions.Http`

### api-config — Configure settings
- `local.settings.json`: Add `StorageAccountName`, `AzureAdTenantId`, `AzureAdClientId`, `AzureAdAudience`
- `host.json`: Configure CORS to allow the D365 origin (`https://org17ab2446.crm.dynamics.com`)
- `Program.cs`: Register services (BlobServiceClient with DefaultAzureCredential, token validation middleware)

---

## Phase 2: Implement Endpoints

### api-models — Define shared models
- `Models/DocumentItem.cs` — document metadata DTO
- `Models/UploadSession.cs` — chunked upload session state
- `Models/ApiResponses.cs` — response wrappers (ListResponse, UploadResponse)

### api-services — Implement BlobStorageService
- `Services/BlobStorageService.cs`:
  - `ListDocumentsAsync(entityName, recordId, folderId?)` → list blobs in `{entity}/{recordId}/` path
  - `UploadDocumentAsync(entityName, recordId, fileName, stream)` → upload single file
  - `GetUploadSessionAsync(sessionId)` / `CreateUploadSessionAsync(...)` → chunked session management
  - `UploadChunkAsync(sessionId, chunkIndex, stream)` → store chunk as temp blob
  - `CommitUploadAsync(sessionId)` → assemble chunks into final blob, clean up temps
  - `DownloadDocumentAsync(documentId, range?)` → stream blob with range support
  - Auto-create containers/folders if missing

### api-auth — Implement auth middleware
- `Middleware/AuthMiddleware.cs`: Validate Bearer token using Microsoft.Identity.Web
- Extract user identity (display name) from claims for `uploadedBy`

### api-list — Implement List endpoint
- `Functions/ListDocuments.cs`: `GET /api/documents/list?entityName=...&recordId=...&folderId=...`
- Returns `{ documents: [...] }` with full metadata (documentId, fileName, fileExtension, fileSizeBytes, contentType, uploadedOn, uploadedBy)
- Error responses: 401, 403, 500

### api-upload-single — Implement single upload
- `Functions/UploadDocument.cs`: `POST /api/documents/upload`
- Multipart form data: file, entityName, recordId, fileName
- Returns 201 with documentId, fileName, fileSizeBytes, uploadedOn

### api-upload-chunked — Implement chunked upload (3+1 endpoints)
- `Functions/UploadInitiate.cs`: `POST /api/documents/upload/initiate` → create session, return uploadSessionId
- `Functions/UploadChunk.cs`: `POST /api/documents/upload/chunk` → store chunk blob
- `Functions/UploadCommit.cs`: `POST /api/documents/upload/commit` → assemble and clean up
- `Functions/UploadSessionStatus.cs`: `GET /api/documents/upload/session/{uploadSessionId}` → last committed chunk index (for resume)

### api-download — Implement download
- `Functions/DownloadDocument.cs`: `GET /api/documents/download/{documentId}`
- Stream blob content with correct headers: `Content-Disposition`, `Content-Type`, `Content-Length`, `Accept-Ranges`
- Support `Range` header for resumable downloads (return 206 Partial Content)
- Error responses: 401, 403, 404, 500

---

## Phase 3: Build & Test

### api-build — Build and fix errors
- `dotnet build` — fix all compilation errors

### api-test-local — Test endpoints locally
- `func start` — run locally
- Use `curl` or PowerShell `Invoke-RestMethod` to test:
  1. `GET /api/documents/list?entityName=account&recordId=test-guid` → expect empty list or 200
  2. `POST /api/documents/upload` with a small test file → expect 201
  3. `GET /api/documents/list` again → expect the uploaded file
  4. `GET /api/documents/download/{documentId}` → expect file stream
- Note: Auth validation will be skipped locally unless configured with a real Azure AD app

---

## Blob Storage Path Mapping (from spec)

```
Container:  {entity_logical_name}        → e.g. "account"
Folder:     {crm_record_guid}            → e.g. "a1b2c3d4-e5f6-..."
File:       {original_filename}          → e.g. "Contract_Q3_2025.pdf"
Full path:  account/a1b2c3d4-e5f6-.../Contract_Q3_2025.pdf
```

## Edge Cases (API side)

| Scenario | Behavior |
|----------|----------|
| Container/folder missing | Auto-create on first access |
| File not found on download | 404 with message |
| Token invalid/expired | 401 |
| User lacks permission | 403 |
| Server error | 500 with generic message (no internal details leaked) |
| Orphan chunks | Temp chunks should expire via TTL or background cleanup |
| Concurrent uploads to same path | Last-write-wins (blob storage default) |

## Notes

- Git commits are user-managed
- CORS must allow `https://org17ab2446.crm.dynamics.com`
- `documentId` = URL-safe Base64 encoding of the full blob path (e.g. `account/{recordId}/{fileName}`)
- For production: replace in-memory upload session store with Azure Table Storage or Redis
