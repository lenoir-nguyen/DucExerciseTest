# PCF Control for Azure Blob Storage

## This file summarizes the requirements for a PowerApps Component Framework (PCF) control embedded in a Dynamics 365 Model-Driven App (Account form) to upload, list, and download documents stored in Azure Blob Storage via an authenticated Web App/API middleware layer.

### Key details
- Product: PCF control for document management in Dynamics 365 Model-Driven App
- Entity scope: Account (main form)
- Storage: Azure Blob Storage (accessed only by API)
- Max uploaded file size: 1 GB
- Upload strategy: Chunked/multipart above threshold (default 10 MB); retry/resume support
- Download strategy: Streamed/chunked; supports range requests (resumable)
- Authentication: SSO via Azure AD / Microsoft Entra ID; Bearer token per request
- Core API endpoints: list, upload, download

### Scope
- Upload documents (up to 1 GB) via the API
- Retrieve + display list of documents for the current Account record
- Download any listed document (up to 1 GB)
- Explicitly included (as listed in scope): Mobile (phone) form factor optimization; document preview/inline viewing within the control.

### System architecture overview
- Tier 1 (Client): PCF control embedded in Dynamics 365 Account form (UI rendering, file selection, progress tracking, interactions).
- Tier 2 (API): Web App/API (Azure App Service or equivalent) acting as middleware; authenticated via SSO; exposes REST endpoints for document ops.
- Tier 3 (Storage): Azure Blob Storage; containers/folders mapped to CRM entity + record ID; API is the sole accessor.
- Data flow: PCF Control → (HTTPS + SSO token) → Web App/API → Azure Blob Storage

### API endpoints (public)
- GET /api/documents/list
Description: Retrieve list of documents for a given entity record.
Query params: entityName, recordId, folderId (optional).

- POST /api/documents/upload
Description: Upload a document to the specified container/folder.
Notes: multipart form data; supports chunked upload for large files.

- GET /api/documents/download/{documentId}
Description: Download a specific document by its identifier.
Notes: returns file stream; supports range requests for resumable downloads.


### Azure Blob Storage structure (mapping)
- Container naming: {entity_logical_name} (example: account)
- Record folder naming: {crm_record_guid} (example: a1b2c3d4-e5f6-7890-abcd-ef1234567890)
- File naming: {original_filename} (example: Contract_Q3_2025.pdf)
- Example full blob path: account/a1b2c3d4-e5f6-7890-abcd-ef1234567890/Contract_Q3_2025.pdf

### Authentication flow (SSO)
1. User logs into Dynamics 365 (already authenticated via Azure AD / Entra ID).
2. On PCF initialization, the control acquires an access token from the Dynamics 365 authentication context (e.g., via WebAPI or MSAL.js).
3. Token audience must match the Web App/API’s registered Azure AD application.
4. PCF includes token as Authorization: Bearer <token> for every API request.
5. API validates token, extracts user identity, and processes the request.
6. If token is expired, PCF must silently reacquire or prompt re-authentication.

### Functional requirements
1. Upload
- (Must Have): Provide a file picker to browse/select local files.
- (Should Have): Support drag-and-drop upload.
- (Must Have): Upload files up to 1 GB without browser crashes/timeouts.
- (Must Have): Files larger than configurable chunk threshold (default 10 MB) upload via chunked/multipart to API.
- (Must Have): Show upload progress bar with % complete and ETA.
- (Should Have): Allow cancel of in-progress upload.
- (Should Have): If upload fails mid-transfer, support retry/resume from last successful chunk.
- (Must Have): Validate file size against 1 GB limit before upload; show friendly error if exceeded.
- (Must Have): Pass current entity logical name and record GUID to API for correct container/folder placement.
- (Must Have): Auto-refresh document list on successful upload.
- (Should Have): Restrict upload to configurable file types (e.g., .pdf, .docx, .xlsx, .png, .jpg) and show validation message for disallowed types.

2. Retrieval (document list)
- (Must Have): Call List Documents endpoint on load to fetch documents for the current record.
- (Must Have): Display file name, file type/extension icon, file size (human-readable), upload date/time, and uploaded by (if available).
- (Should Have): Pagination or virtual scrolling when documents exceed threshold (default 50).
- (Should Have): Sort by name, date uploaded, and file size.
- (Should Have): Search/filter by file name.
- (Must Have): Manual Refresh button to re-fetch list.
- (Must Have): Show loading spinner/skeleton during API call.
- (Must Have): Friendly empty state message when no documents exist.

3. Download
- (Must Have): Each document row has a Download action (button/icon).
- (Must Have): Support downloads up to 1 GB via streamed/chunked download from API.
- (Should Have): Show download progress (bar or %).
- (Must Have): Retain original file name and extension.
- (Should Have): On failure, show error + Retry option.
- (Should Have): Handle concurrent downloads gracefully (queue/limit to prevent browser resource exhaustion).

### Non-functional requirements
1. Performance
- (Must Have): 1 GB upload completes in reasonable time (target < 10 minutes on 100 Mbps) without freezing UI thread.
- (Must Have): Document list loads within 3 seconds for up to 200 documents.
- (Should Have): Download initiation (first byte) within 2 seconds of user action.

2. Security
- (Must Have): All API calls authenticated using SSO; PCF acquires and passes user SSO token each request.
- (Must Have): Obtain token from Dynamics 365 auth context; do not store tokens in local storage/cookies.
- (Must Have): Use HTTPS/TLS 1.2+ for PCF ↔ API communication.
-(Must Have): Do not expose API keys/secrets/connection strings in client-side code.

3. Reliability
- (Must Have): Failed uploads/downloads must not corrupt document list or leave orphaned blobs.
- (Should Have): Exponential backoff retry for transient API failures (HTTP 429, 500, 503).

4. Usability & accessibility
- (Must Have): Responsive within Model-Driven App form factors (desktop, tablet).
- (Must Have): User-facing errors are clear, actionable, and non-technical.
- (Should Have): WCAG 2.1 AA (keyboard, screen reader, contrast).

5. Browser support
- (Must Have): Support Edge (Chromium), Chrome, Firefox (latest two major versions).

6. Maintainability
- (Must Have): Develop in TypeScript with strict mode enabled.
- (Should Have): Unit tests with minimum 70% code coverage for core upload/download/list logic.

### Edge cases (expected behaviors)
- File exceeds 1 GB: Block before API call; message: “The selected file exceeds the maximum allowed size of 1 GB. Please select a smaller file.”
- Disallowed file type: Block upload; show allowed types; message: “This file type is not allowed. Permitted types: .pdf, .docx, .xlsx, .png, .jpg”
- Network timeout during upload: Pause; offer retry/resume; message: “Upload interrupted due to a network issue. Click Retry to resume.”
- SSO token expired: Silent refresh; else prompt; message: “Your session has expired. Please sign in again to continue.”
- API returns 403 Forbidden: Permission error; message: “You do not have permission to perform this action. Contact your administrator.”
- API returns 404 on download: Missing file; message: “This document could not be found. It may have been moved or deleted.”
- API returns 500/503: Retry with backoff; after max retries show error; message: “Something went wrong on the server. Please try again in a moment.”
- Blob container/folder missing: API auto-creates; if still fails, show error; message: “Unable to initialize storage for this record. Contact your administrator.”

### UI/UX requirements
1. Layout
- Occupy full width of the form section where placed.
- Configurable minimum height (default 400px); expands as needed.
- Layout includes: toolbar (upload, search, refresh), document list/grid, and status/notification area.
2. Interaction patterns
- Upload: “Upload” button or drag-and-drop into drop zone.
- Download: Download icon/button on any document row.
- Refresh: Toolbar “Refresh” button; optional pull-to-refresh on touch devices.
- Notifications: Use Fluent UI MessageBar at top; successes auto-dismiss after 5 seconds; errors persist until dismissed.

## Dependencies / prerequisites
- Microsoft Power Apps CLI (pac) for PCF development and solution packaging.
- Node.js (LTS) + npm for building the PCF control.
- Fluent UI React for UI components.
- Azure AD / Entra ID tenant with appropriate permissions for token acquisition.
- `@azure/msal-browser` npm package for token acquisition.

---

## Control Configuration

- **Type**: Virtual field control (use `pac pcf init --template field`)
- **Namespace**: `DucDemo`
- **Control name**: `BlobDocumentControl`
- **Scaffold location**: `src/` folder (same project as PhoneFormatterControl)

> **Why virtual?** This control renders a full document management panel (not a single bound field value). A virtual field control is placed on a form section without requiring a real bound Dataverse column.

### Manifest Input Properties

| Property | Type | Usage | Required | Default | Description |
|----------|------|-------|----------|---------|-------------|
| `apiBaseUrl` | `SingleLine.URL` | input | yes | `TBD_API_BASE_URL` | Base URL of the Web App/API middleware (e.g. `https://your-api.azurewebsites.net`) |
| `apiScope` | `SingleLine.Text` | input | yes | `TBD_API_SCOPE` | Azure AD scope/App ID URI for token acquisition (e.g. `api://your-api-client-id/.default`) |
| `chunkSizeThreshold` | `Whole.None` | input | no | `10` | File size threshold in MB above which chunked upload is used |
| `allowedFileTypes` | `SingleLine.Text` | input | no | `.pdf,.docx,.xlsx,.png,.jpg` | Comma-separated list of allowed file extensions |
| `minHeight` | `Whole.None` | input | no | `400` | Minimum height of the control in pixels |

### How the Control Reads Record Context

The PCF context API provides the current entity and record:

```typescript
const entityLogicalName = context.page.entityTypeName;  // e.g. "account"
const recordId = context.page.entityId;                  // e.g. "a1b2c3d4-e5f6-..."
```

These values are passed as `entityName` and `recordId` query params to the List endpoint and as body fields to the Upload endpoint. Do NOT add these as manifest properties — always read from `context.page`.

---

## Token Acquisition

Use MSAL.js (`@azure/msal-browser`) to silently acquire a token for the Web App/API on every request.

### Setup

Install: `npm install @azure/msal-browser`

### Implementation Pattern

```typescript
import { PublicClientApplication, InteractionRequiredAuthError } from "@azure/msal-browser";

// Initialize once (e.g. in the PCF init() method)
const msalInstance = new PublicClientApplication({
  auth: {
    clientId: "TBD_D365_APP_CLIENT_ID",   // TODO: Azure AD Application (client) ID of the D365 org app registration
    authority: `https://login.microsoftonline.com/TBD_TENANT_ID`  // TODO: Azure AD Tenant ID (GUID)
  }
});

async function getAccessToken(apiScope: string): Promise<string> {
  const accounts = msalInstance.getAllAccounts();
  const request = { scopes: [apiScope], account: accounts[0] };
  try {
    const result = await msalInstance.acquireTokenSilent(request);
    return result.accessToken;
  } catch (e) {
    if (e instanceof InteractionRequiredAuthError) {
      // Silent refresh failed — trigger interactive login
      const result = await msalInstance.acquireTokenPopup(request);
      return result.accessToken;
    }
    throw e;
  }
}
```

- The `apiScope` value comes from the `apiScope` manifest input property.
- Attach the token to every API request: `Authorization: Bearer <token>`.
- **Never** store the token in `localStorage`, `sessionStorage`, or cookies.
- If `acquireTokenPopup` is triggered, show a loading indicator and resume the operation after login.

---

## API Schemas

The Web App/API must implement the following REST contracts. A full Swagger/OpenAPI file should be maintained separately, but the PCF control is built against these schemas.

### GET /api/documents/list

**Request**

| Parameter | Location | Type | Required | Description |
|-----------|----------|------|----------|-------------|
| `entityName` | query | string | yes | CRM entity logical name (e.g. `account`) |
| `recordId` | query | string (GUID) | yes | CRM record GUID |
| `folderId` | query | string | no | Optional subfolder override |

**Response `200 OK`**

```json
{
  "documents": [
    {
      "documentId": "string (unique identifier for this blob)",
      "fileName": "string",
      "fileExtension": "string (e.g. .pdf)",
      "fileSizeBytes": 0,
      "contentType": "string (MIME type, e.g. application/pdf)",
      "uploadedOn": "ISO 8601 datetime string",
      "uploadedBy": "string (display name, optional — null if unavailable)"
    }
  ]
}
```

**Error responses**: `401 Unauthorized`, `403 Forbidden`, `500 Internal Server Error`

---

### POST /api/documents/upload

Two modes depending on file size vs. chunk threshold:

#### Mode A — Single upload (file ≤ chunk threshold)

**Request**: `multipart/form-data`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `file` | binary | yes | File content |
| `entityName` | string | yes | CRM entity logical name |
| `recordId` | string (GUID) | yes | CRM record GUID |
| `fileName` | string | yes | Original file name with extension |

**Response `201 Created`**

```json
{
  "documentId": "string",
  "fileName": "string",
  "fileSizeBytes": 0,
  "uploadedOn": "ISO 8601 datetime string"
}
```

#### Mode B — Chunked upload (file > chunk threshold)

**Step 1 — Initiate session**: `POST /api/documents/upload/initiate`

Request body (JSON):
```json
{
  "entityName": "string",
  "recordId": "string (GUID)",
  "fileName": "string",
  "totalSizeBytes": 0,
  "totalChunks": 0
}
```
Response `200 OK`:
```json
{ "uploadSessionId": "string (GUID)" }
```

**Step 2 — Upload chunk**: `POST /api/documents/upload/chunk`

Request: `multipart/form-data`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `uploadSessionId` | string | yes | Session ID from Step 1 |
| `chunkIndex` | integer | yes | Zero-based chunk index |
| `chunk` | binary | yes | Chunk content |

Response `200 OK`:
```json
{ "received": true }
```

**Step 3 — Commit**: `POST /api/documents/upload/commit`

Request body (JSON):
```json
{ "uploadSessionId": "string" }
```
Response `201 Created`:
```json
{
  "documentId": "string",
  "fileName": "string",
  "fileSizeBytes": 0,
  "uploadedOn": "ISO 8601 datetime string"
}
```

> If a chunk upload fails, retry that chunk (same `chunkIndex`). On reconnect, call a `GET /api/documents/upload/session/{uploadSessionId}` endpoint to determine the last committed chunk index and resume from there.

---

### GET /api/documents/download/{documentId}

**Request**

| Parameter | Location | Type | Required | Description |
|-----------|----------|------|----------|-------------|
| `documentId` | path | string | yes | Document identifier from list response |
| `Range` | header | string | no | HTTP Range header for resumable downloads (e.g. `bytes=0-10485759`) |

**Response `200 OK` / `206 Partial Content`**

- Body: raw file stream (binary)
- Headers:
  - `Content-Disposition: attachment; filename="<original filename>"`
  - `Content-Type: <MIME type>`
  - `Content-Length: <total bytes>`
  - `Accept-Ranges: bytes`

**Error responses**: `401`, `403`, `404 Not Found`, `500`

---

## Chunked Upload Implementation Notes

- Split the file using the browser `File.slice(start, end)` API.
- Chunk size = `chunkSizeThreshold` input property × 1,048,576 bytes (default 10 MB).
- Upload chunks sequentially (not in parallel) to preserve order and simplify resume logic.
- On failure of any chunk: wait 2 seconds, retry up to 3 times with exponential backoff. After 3 failures, pause and surface a "Retry" option to the user.
- Track progress: `uploadedBytes += chunk.size` after each successful chunk response; compute `%` as `(uploadedBytes / totalBytes) * 100`.

---

## Document Preview

- Support inline preview for the following file types when the user clicks a "Preview" icon on a document row:
  - **PDF**: Render in an `<iframe>` using a blob URL (`URL.createObjectURL(blob)`) obtained by calling the Download endpoint. Set `<iframe>` height to 600px inside a modal dialog.
  - **Images** (`.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`): Render in an `<img>` tag inside a modal dialog. Max display size: 100% width, max-height 80vh.
  - **Other file types**: Do not attempt preview — show message: "Preview is not available for this file type. Use the Download button to open it."
- Use a **Fluent UI Panel** (side panel or Dialog) as the preview container.
- Preview is triggered by a dedicated "Preview" icon/button on each document row (separate from the Download button).
- Cap preview file size at **50 MB**; files larger than this should show: "This file is too large to preview. Use the Download button instead."
- The preview dialog must be dismissible (close button + Escape key).

---

## Mobile Form Factor

- **Breakpoint**: Apply mobile layout when the control's container width ≤ 480px (use `ResizeObserver` to detect).
- **Mobile layout changes**:
  - Toolbar stacks vertically (Upload button full width, then Search field full width, then Refresh button).
  - Document list switches from a multi-column grid/table to a single-column card list. Each card shows: file name (truncated), file type icon, file size, upload date.
  - Download and Preview actions collapse into a `...` overflow menu per card row.
  - Drag-and-drop upload zone is hidden (not supported on mobile); file selection uses the file picker only.
  - Pull-to-refresh gesture supported on touch devices via a touch event listener on the scroll container.
- The `minHeight` input property applies to all form factors.

---

## Deployment Configuration

- **Publisher prefix**: `hsl`
- **Publisher display name**: `TBD_PUBLISHER_DISPLAY_NAME`
- **Solution unique name**: `TBD_SOLUTION_UNIQUE_NAME`
- **Solution display name**: `Duc AI Demo Solution`

> These values are used with the `pac-deploy` skill. If your environment uses a different publisher, update these values before running `pac pcf push`.

---

## Testing

### Test Cases

| # | Action | Expected Result |
|---|--------|-----------------|
| T1 | Load control on Account form | Document list loads; if empty, shows "No documents found" message |
| T2 | Click Upload, select a `.pdf` file ≤ 10 MB | Single-chunk upload, progress bar reaches 100%, list refreshes with new file |
| T3 | Upload a file > 10 MB (e.g. 25 MB `.docx`) | Chunked upload; progress bar updates per chunk; file appears in list after commit |
| T4 | Upload a `.exe` file (disallowed type) | Error before API call: "This file type is not allowed. Permitted types: .pdf, .docx, .xlsx, .png, .jpg" |
| T5 | Upload a file > 1 GB | Blocked before API call: "The selected file exceeds the maximum allowed size of 1 GB. Please select a smaller file." |
| T6 | Click Download on a listed file | File downloads with original file name and correct extension |
| T7 | Click Preview on a `.pdf` file | PDF renders in modal iframe |
| T8 | Click Preview on a `.jpg` image | Image renders in modal dialog |
| T9 | Click Preview on a `.docx` file | "Preview is not available for this file type." message shown |
| T10 | Click Refresh button | List re-fetches from API; spinner shown during call |
| T11 | Simulate API 500 response | Retry with backoff; after max retries: "Something went wrong on the server. Please try again in a moment." |
| T12 | Simulate expired SSO token | Token silently refreshed; if interaction required, re-auth prompt shown |
| T13 | Resize control container to ≤ 480px | Mobile card layout activates; toolbar stacks vertically |
| T14 | Drag-and-drop a file onto the drop zone (desktop) | File upload initiated same as file picker |

### Verification Steps (per test)

1. Open the Account form in your D365 environment (or use the local test harness for T1–T14 where possible).
2. Perform the action in the **Action** column.
3. Verify the **Expected Result** matches what is shown in the control.
4. Check browser console — no unhandled errors or uncaught promise rejections.
5. For upload tests: verify the file appears in the list after upload completes.
6. For download tests: verify the downloaded file opens correctly and has the original file name.

### What to Look For

- Progress bar appears and updates during upload/download
- All user-facing error messages are clear and non-technical
- The document list auto-refreshes after a successful upload
- No duplicate entries appear in the list after refresh
- SSO token is never exposed in console logs or network request bodies
- On mobile layout: card list is readable; overflow menu works correctly