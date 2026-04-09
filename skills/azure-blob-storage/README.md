# Azure Blob Storage Patterns

A reference guide for working with Azure Blob Storage in .NET APIs — covering container conventions, upload patterns (single + chunked), download with range support, and document ID encoding.

---

## Container & Blob Path Conventions

```
Storage Account: mystorageaccount
├── account/                          ← Container per entity type
│   ├── {record-guid-1}/             ← Virtual folder per CRM record
│   │   ├── Contract.pdf
│   │   ├── Invoice.xlsx
│   │   └── Photo.png
│   └── {record-guid-2}/
│       └── Report.docx
├── contact/                          ← Another entity container
│   └── {record-guid}/
│       └── Resume.pdf
└── upload-chunks/                    ← Temporary chunks (cleaned up after commit)
    └── {session-id}/
        ├── 000000                   ← Zero-padded chunk index
        ├── 000001
        └── 000002
```

### Naming Rules

| Resource | Rules | Example |
|----------|-------|---------|
| **Container** | 3-63 chars, lowercase, alphanumeric + hyphens, no underscores | `account`, `upload-chunks` |
| **Blob path** | Any Unicode, `/` creates virtual folders, max 1024 chars | `{guid}/Contract.pdf` |
| **Metadata keys** | C# identifiers (no hyphens), case-insensitive | `uploadedBy`, `contentType` |

> ⚠️ **Common mistake:** Container names cannot contain underscores (`__upload-chunks__` ❌). Use hyphens instead (`upload-chunks` ✅).

---

## BlobServiceClient Setup

```csharp
// Production: Managed Identity (no connection strings!)
var blobUri = new Uri($"https://{storageAccountName}.blob.core.windows.net");
var client = new BlobServiceClient(blobUri, new DefaultAzureCredential());

// Local development: Azurite emulator
var client = new BlobServiceClient("UseDevelopmentStorage=true");
```

### Required IAM Role

The Function App's Managed Identity needs:
- **Storage Blob Data Contributor** on the Storage Account

```bash
az role assignment create \
    --assignee <managed-identity-principal-id> \
    --role "Storage Blob Data Contributor" \
    --scope /subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.Storage/storageAccounts/<account>
```

---

## Document ID Encoding/Decoding

Opaque document IDs prevent clients from guessing or manipulating blob paths.

```csharp
// Encode: containerName + "|" + blobPath → URL-safe Base64
private static string EncodeDocumentId(string containerName, string blobPath)
{
    var raw = $"{containerName}|{blobPath}";
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(raw))
        .Replace('+', '-')    // URL-safe
        .Replace('/', '_')    // URL-safe
        .TrimEnd('=');        // Remove padding
}

// Decode: URL-safe Base64 → containerName + blobPath
private static (string ContainerName, string BlobPath) DecodeDocumentId(string documentId)
{
    var padded = documentId.Replace('-', '+').Replace('_', '/');
    switch (padded.Length % 4)
    {
        case 2: padded += "=="; break;
        case 3: padded += "="; break;
    }
    var raw = Encoding.UTF8.GetString(Convert.FromBase64String(padded));
    var parts = raw.Split('|', 2);
    return (parts[0], parts[1]);
}
```

**Example:**
```
Container: "account"
Blob path: "a1b2c3d4/Contract.pdf"
Encoded:   "YWNjb3VudHxhMWIyYzNkNC9Db250cmFjdC5wZGY"
```

---

## Single File Upload

```csharp
public async Task<UploadResponse> UploadDocumentAsync(
    string entityName, string recordId, string fileName,
    Stream content, string contentType, string? uploadedBy)
{
    var containerClient = _blobServiceClient.GetBlobContainerClient(entityName);
    await containerClient.CreateIfNotExistsAsync();

    var blobPath = $"{recordId}/{fileName}";
    var blobClient = containerClient.GetBlobClient(blobPath);

    await blobClient.UploadAsync(content, new BlobUploadOptions
    {
        HttpHeaders = new BlobHttpHeaders { ContentType = contentType },
        Metadata = new Dictionary<string, string>
        {
            ["uploadedBy"] = uploadedBy ?? "Unknown"
        }
    });

    var properties = await blobClient.GetPropertiesAsync();
    return new UploadResponse
    {
        DocumentId = EncodeDocumentId(entityName, blobPath),
        FileName = fileName,
        FileSizeBytes = properties.Value.ContentLength,
        UploadedOn = properties.Value.CreatedOn.ToString("o")
    };
}
```

---

## Chunked Upload Flow

For files larger than a configurable threshold (e.g., 10 MB), use chunked uploads to handle unreliable networks and show progress.

### Session Manager (In-Memory)

```csharp
public class UploadSessionManager
{
    private readonly ConcurrentDictionary<string, UploadSession> _sessions = new();

    public UploadSession CreateSession(string entityName, string recordId,
        string fileName, long totalSizeBytes, int totalChunks, string? uploadedBy)
    {
        var session = new UploadSession
        {
            SessionId = Guid.NewGuid().ToString(),
            EntityName = entityName,
            RecordId = recordId,
            FileName = fileName,
            TotalSizeBytes = totalSizeBytes,
            TotalChunks = totalChunks,
            UploadedBy = uploadedBy,
            ReceivedChunks = new HashSet<int>()
        };
        _sessions[session.SessionId] = session;
        return session;
    }

    public void MarkChunkReceived(string sessionId, int chunkIndex) { ... }
    public UploadSession? GetSession(string sessionId) { ... }
    public void RemoveSession(string sessionId) { ... }
}
```

> **Production note:** Use Azure Cache for Redis or a database instead of in-memory storage to survive app restarts.

### Chunk Storage

```csharp
public async Task UploadChunkAsync(string sessionId, int chunkIndex, Stream content)
{
    var containerClient = _blobServiceClient.GetBlobContainerClient("upload-chunks");
    await containerClient.CreateIfNotExistsAsync();

    // Zero-padded index ensures correct ordering
    var blobPath = $"{sessionId}/{chunkIndex:D6}";
    var blobClient = containerClient.GetBlobClient(blobPath);
    await blobClient.UploadAsync(content, overwrite: true);
}
```

### Chunk Assembly & Commit

```csharp
public async Task<UploadResponse> CommitChunksAsync(UploadSession session)
{
    var chunkContainer = _blobServiceClient.GetBlobContainerClient("upload-chunks");
    var targetContainer = _blobServiceClient.GetBlobContainerClient(session.EntityName);
    await targetContainer.CreateIfNotExistsAsync();

    // Assemble all chunks in order
    using var assembledStream = new MemoryStream();
    for (int i = 0; i < session.TotalChunks; i++)
    {
        var chunkBlob = chunkContainer.GetBlobClient($"{session.SessionId}/{i:D6}");
        using var chunkStream = await chunkBlob.OpenReadAsync();
        await chunkStream.CopyToAsync(assembledStream);
    }
    assembledStream.Position = 0;

    // Upload final blob
    var blobPath = $"{session.RecordId}/{session.FileName}";
    var targetBlob = targetContainer.GetBlobClient(blobPath);
    await targetBlob.UploadAsync(assembledStream, new BlobUploadOptions
    {
        HttpHeaders = new BlobHttpHeaders { ContentType = GetContentType(session.FileName) },
        Metadata = new Dictionary<string, string>
        {
            ["uploadedBy"] = session.UploadedBy ?? "Unknown"
        }
    });

    // Clean up temporary chunks
    for (int i = 0; i < session.TotalChunks; i++)
    {
        var chunkBlob = chunkContainer.GetBlobClient($"{session.SessionId}/{i:D6}");
        await chunkBlob.DeleteIfExistsAsync();
    }

    var props = await targetBlob.GetPropertiesAsync();
    return new UploadResponse { ... };
}
```

### Frontend Chunked Upload (TypeScript)

```typescript
private async _chunkedUpload(file: File, chunkBytes: number): Promise<void> {
    const totalChunks = Math.ceil(file.size / chunkBytes);

    // 1. Initiate
    const initResp = await this._apiRequest("POST", "/api/documents/upload/initiate", {
        body: JSON.stringify({ entityName, recordId, fileName: file.name,
            totalSizeBytes: file.size, totalChunks }),
        headers: { "Content-Type": "application/json" }
    });
    const { UploadSessionId } = await initResp.json();

    // 2. Upload chunks with retry
    for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkBytes;
        const end = Math.min(start + chunkBytes, file.size);
        const chunk = file.slice(start, end);

        let retries = 0;
        while (retries < 3) {
            try {
                const form = new FormData();
                form.append("chunk", chunk);
                await this._apiRequest("POST",
                    `/api/documents/upload/chunk?uploadSessionId=${UploadSessionId}&chunkIndex=${i}`,
                    { body: form });
                break;
            } catch {
                retries++;
                if (retries >= 3) throw new Error("Chunk upload failed after 3 retries");
                await this._delay(2000 * Math.pow(2, retries - 1));  // Exponential backoff
            }
        }
        this._updateProgress(end, file.size, Math.round((end / file.size) * 100));
    }

    // 3. Commit
    await this._apiRequest("POST", "/api/documents/upload/commit", {
        body: JSON.stringify({ uploadSessionId: UploadSessionId }),
        headers: { "Content-Type": "application/json" }
    });
}
```

---

## Download with Range Support

```csharp
public async Task<(Stream, string, string, long)?> DownloadDocumentAsync(string documentId)
{
    var (containerName, blobPath) = DecodeDocumentId(documentId);
    var container = _blobServiceClient.GetBlobContainerClient(containerName);
    var blob = container.GetBlobClient(blobPath);

    if (!await blob.ExistsAsync()) return null;

    var props = await blob.GetPropertiesAsync();
    var stream = await blob.OpenReadAsync();
    var fileName = Path.GetFileName(blobPath);

    return (stream, props.Value.ContentType, fileName, props.Value.ContentLength);
}

// Range download for partial content (HTTP 206)
public async Task<(Stream, string, string, long, long, long)?> DownloadDocumentRangeAsync(
    string documentId, long rangeStart, long rangeEnd)
{
    var (containerName, blobPath) = DecodeDocumentId(documentId);
    var blob = _blobServiceClient.GetBlobContainerClient(containerName).GetBlobClient(blobPath);

    var props = await blob.GetPropertiesAsync();
    var totalLength = props.Value.ContentLength;
    if (rangeEnd <= 0 || rangeEnd >= totalLength) rangeEnd = totalLength - 1;

    var range = new Azure.HttpRange(rangeStart, rangeEnd - rangeStart + 1);
    var download = await blob.DownloadStreamingAsync(new BlobDownloadOptions { Range = range });

    return (download.Value.Content, props.Value.ContentType,
            Path.GetFileName(blobPath), totalLength, rangeStart, rangeEnd);
}
```

---

## Content Type Mapping

```csharp
private static string GetContentType(string fileName)
{
    var ext = Path.GetExtension(fileName).ToLowerInvariant();
    return ext switch
    {
        ".pdf"  => "application/pdf",
        ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".png"  => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif"  => "image/gif",
        ".webp" => "image/webp",
        _       => "application/octet-stream"
    };
}
```

---

## Listing Documents

```csharp
public async Task<List<DocumentItem>> ListDocumentsAsync(
    string entityName, string recordId, string? folderId = null)
{
    var container = _blobServiceClient.GetBlobContainerClient(entityName);
    if (!await container.ExistsAsync()) return new List<DocumentItem>();

    var prefix = folderId != null
        ? $"{recordId}/{folderId}/"
        : $"{recordId}/";

    var documents = new List<DocumentItem>();
    await foreach (var blob in container.GetBlobsAsync(
        traits: BlobTraits.Metadata, prefix: prefix))
    {
        // Skip temporary chunk files
        if (blob.Name.Contains("/__chunks__/")) continue;

        var fileName = Path.GetFileName(blob.Name);
        documents.Add(new DocumentItem
        {
            DocumentId = EncodeDocumentId(entityName, blob.Name),
            FileName = fileName,
            FileExtension = Path.GetExtension(fileName),
            FileSizeBytes = blob.Properties.ContentLength ?? 0,
            ContentType = blob.Properties.ContentType ?? "application/octet-stream",
            UploadedOn = blob.Properties.CreatedOn?.ToString("o") ?? "",
            UploadedBy = blob.Metadata.TryGetValue("uploadedBy", out var user) ? user : null
        });
    }

    return documents.OrderBy(d => d.FileName).ToList();
}
```

---

## Gotchas & Lessons Learned

1. **Container names** — no underscores, no uppercase, 3-63 chars, start with letter/number
2. **`CreateIfNotExistsAsync()`** — always call before first access; it's idempotent
3. **Metadata values** — keys must be valid C# identifiers; values are strings only
4. **`DefaultAzureCredential`** — handles Managed Identity, Azure CLI, VS credentials automatically
5. **Chunk cleanup** — always delete temporary chunks after commit to avoid storage costs
6. **Zero-padded indices** — `{i:D6}` ensures chunks are listed in order (000000, 000001, ...)
7. **Stream position** — reset `stream.Position = 0` after writing before uploading
8. **Blob overwrite** — `UploadAsync` fails by default if blob exists; use `overwrite: true` for chunks
