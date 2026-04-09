# PCF Control Lifecycle & Architecture

A reference guide for building PowerApps Component Framework (PCF) field controls using TypeScript and DOM manipulation.

---

## Project Scaffolding

```bash
mkdir src && cd src
pac pcf init --namespace <Namespace> --name <ControlName> --template field
npm install
```

**Key files after scaffolding:**

| File | Purpose |
|------|---------|
| `ControlManifest.Input.xml` | Control metadata, properties, external service domains |
| `index.ts` | Main control class — lifecycle methods live here |
| `css/<ControlName>.css` | Styles bundled with the control |
| `generated/ManifestTypes.d.ts` | Auto-generated TypeScript types from manifest |
| `tsconfig.json` | TypeScript config (strict mode recommended) |
| `package.json` | Dependencies — add npm packages here |
| `*.pcfproj` | .NET project file for `pac pcf push` |

---

## Control Manifest (`ControlManifest.Input.xml`)

```xml
<manifest>
  <control namespace="MyNamespace" constructor="MyControl"
           version="0.0.1" display-name-key="My Control"
           description-key="Description" control-type="standard">

    <!-- Declare external domains the control needs to reach -->
    <external-service-usage enabled="true">
      <domain>login.microsoftonline.com</domain>
      <domain>my-api.azurewebsites.net</domain>
    </external-service-usage>

    <!-- Bound property — attaches control to a form field -->
    <property name="sampleProperty" display-name-key="Bound Field"
              of-type="SingleLine.Text" usage="bound" required="true" />

    <!-- Input-only configuration properties -->
    <property name="apiBaseUrl" display-name-key="API Base URL"
              of-type="SingleLine.URL" usage="input" required="true"
              default-value="https://my-api.azurewebsites.net" />

    <property name="chunkSizeThreshold" display-name-key="Chunk Size (MB)"
              of-type="Whole.None" usage="input" required="false"
              default-value="10" />

    <resources>
      <code path="index.ts" order="1" />
      <css path="css/MyControl.css" order="1" />
    </resources>
  </control>
</manifest>
```

### Property Types

| `of-type` | TypeScript | Use Case |
|-----------|-----------|----------|
| `SingleLine.Text` | `string` | Text fields, comma-separated lists |
| `SingleLine.URL` | `string` | API endpoints |
| `Whole.None` | `number` | Integer config (thresholds, heights) |
| `TwoOptions` | `boolean` | Feature flags |
| `Multiple` | `string` | Multi-line text |

### External Service Usage

Required when the control makes HTTP requests to external domains. Without this declaration, network calls from the control will be blocked in production D365 environments.

---

## Lifecycle Methods

```typescript
export class MyControl implements ComponentFramework.StandardControl<IInputs, IOutputs> {
    private _container!: HTMLDivElement;
    private _context!: ComponentFramework.Context<IInputs>;
    private _notifyOutputChanged!: () => void;

    constructor() { }

    /**
     * Called ONCE when the control first loads.
     * Use for: reading config, building DOM, attaching event listeners,
     * starting observers, loading initial data.
     */
    public init(
        context: ComponentFramework.Context<IInputs>,
        notifyOutputChanged: () => void,
        _state: ComponentFramework.Dictionary,
        container: HTMLDivElement
    ): void {
        this._context = context;
        this._notifyOutputChanged = notifyOutputChanged;
        this._container = container;

        this._readConfig(context);
        this._buildUI();           // Create DOM elements
        this._setupObservers();    // ResizeObserver, MutationObserver, etc.
        this._loadInitialData();   // Async data fetch
    }

    /**
     * Called on EVERY framework update cycle (field value change, form save,
     * resize, etc.). Keep this LIGHTWEIGHT — no DOM rebuilds.
     */
    public updateView(context: ComponentFramework.Context<IInputs>): void {
        this._context = context;
        this._readConfig(context);

        // Detect state changes and update UI minimally
        const isDisabled = context.mode.isControlDisabled;
        this._root.classList.toggle("readonly", isDisabled);
    }

    /**
     * Return values to write back to the bound field.
     * Return {} if the control is display-only.
     */
    public getOutputs(): IOutputs {
        return {};
    }

    /**
     * Called when the control is removed from the DOM.
     * Clean up: disconnect observers, abort in-flight requests, remove listeners.
     */
    public destroy(): void {
        if (this._resizeObserver) this._resizeObserver.disconnect();
        if (this._abortController) this._abortController.abort();
    }
}
```

### Key Rules

1. **`init` runs once** — build all DOM here; don't rebuild in `updateView`
2. **`updateView` runs frequently** — only toggle CSS classes, update text content
3. **`getOutputs` is pull-based** — call `notifyOutputChanged()` first to trigger it
4. **`destroy` must clean up** — observers, intervals, abort controllers, event listeners

---

## Reading Configuration

```typescript
private _readConfig(context: ComponentFramework.Context<IInputs>): void {
    const p = context.parameters;
    this._apiBaseUrl = (p.apiBaseUrl?.raw as string) || "";
    this._apiScope = (p.apiScope?.raw as string) || "";
    this._threshold = (p.chunkSizeThreshold?.raw as number) || 10;
    this._isReadOnly = context.mode.isControlDisabled;

    // Parse comma-separated list
    const typesStr = (p.allowedFileTypes?.raw as string) || ".pdf,.docx";
    this._allowedTypes = typesStr.split(",").map(t => t.trim().toLowerCase());
}
```

### Accessing D365 Context

```typescript
// Entity name and record ID (for record-scoped data)
const entityName = (context as any).page?.entityTypeName || "account";
const recordId = (context as any).page?.entityId || "";

// Current user info
const userName = (context as any).userSettings?.userName;

// Xrm global context (available in D365, not in test harness)
const xrm = (window as any).Xrm;
const orgUrl = xrm?.Utility?.getGlobalContext()?.getClientUrl();
```

---

## DOM-Based UI Construction

PCF controls use raw DOM manipulation (no React/Angular). Build your entire DOM tree in `init()` and store references to elements you'll update later.

```typescript
private _buildUI(): void {
    this._root = document.createElement("div");
    this._root.className = "my-control";

    // Toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "toolbar";

    const uploadBtn = document.createElement("button");
    uploadBtn.className = "btn-upload";
    uploadBtn.textContent = "Upload";
    uploadBtn.addEventListener("click", () => this._handleUpload());
    toolbar.appendChild(uploadBtn);

    // Hidden file input
    this._fileInput = document.createElement("input");
    this._fileInput.type = "file";
    this._fileInput.style.display = "none";
    this._fileInput.addEventListener("change", () => {
        const file = this._fileInput.files?.[0];
        if (file) this._processFile(file);
        this._fileInput.value = ""; // Reset for re-selection
    });

    this._root.appendChild(toolbar);
    this._root.appendChild(this._fileInput);
    this._container.appendChild(this._root);
}
```

### XSS Protection

Always sanitize user-provided text before inserting into DOM:

```typescript
private _escapeHtml(text: string): string {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
}
```

---

## Responsive Design

Use `ResizeObserver` to detect container width changes and toggle between desktop (table) and mobile (card) layouts:

```typescript
private _setupResizeObserver(): void {
    this._resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
            const width = entry.contentRect.width;
            const wasMobile = this._isMobile;
            this._isMobile = width <= 480;
            if (wasMobile !== this._isMobile) {
                this._root.classList.toggle("mobile", this._isMobile);
            }
        }
    });
    this._resizeObserver.observe(this._root);
}
```

```css
/* Desktop: show table, hide cards */
.my-control .grid-wrapper { display: block; }
.my-control .cards { display: none; }

/* Mobile: hide table, show cards */
.my-control.mobile .grid-wrapper { display: none; }
.my-control.mobile .cards { display: flex; flex-direction: column; }
.my-control.mobile .toolbar { flex-direction: column; }
.my-control.mobile .toolbar button { width: 100%; }
```

---

## Build & Test

```bash
npm run build                    # Build the control
npm start watch                  # Start test harness at localhost:8181
pac pcf push --publisher-prefix <your-prefix>  # Deploy to D365 (from pcfproj directory)
```

### Test Harness Notes

- The test harness at `localhost:8181` simulates a D365 form
- `context.mode.isControlDisabled` is always `false` in harness
- `context.page.entityTypeName` and `context.page.entityId` are NOT available — use fallback defaults
- External API calls work normally (no CORS restrictions in harness)

---

## Common Patterns

### Status Messages (Toast Notifications)

```typescript
private _showMessage(text: string, type: "success" | "error" | "info"): void {
    const bar = document.createElement("div");
    bar.className = `messagebar ${type}`;
    bar.innerHTML = `<span>${this._escapeHtml(text)}</span>`;

    const dismiss = document.createElement("button");
    dismiss.textContent = "×";
    dismiss.addEventListener("click", () => bar.remove());
    bar.appendChild(dismiss);

    this._statusArea.appendChild(bar);

    if (type === "success") {
        setTimeout(() => bar.remove(), 5000);
    }
}
```

### Loading Spinner

```typescript
private _showLoading(show: boolean): void {
    this._loadingEl.style.display = show ? "flex" : "none";
    this._gridWrapper.style.display = show ? "none" : "";
}
```

### Drag and Drop

```typescript
private _setupDragDrop(): void {
    this._dropzone.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._dropzone.classList.add("drag-over");
    });
    this._dropzone.addEventListener("dragleave", () => {
        this._dropzone.classList.remove("drag-over");
    });
    this._dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._dropzone.classList.remove("drag-over");
        const file = e.dataTransfer?.files[0];
        if (file) this._processFile(file);
    });
}
```

---

## CSS Design System (Fluent UI)

Standard Fluent UI tokens for D365 consistency:

```css
:root {
    --primary: #0078d4;
    --text-primary: #323130;
    --text-secondary: #605e5c;
    --border: #c8c6c4;
    --bg-hover: #f3f2f1;
    --bg-light: #faf9f8;
    --success: #107c10;
    --error: #a80000;
    --font: "Segoe UI", "Segoe UI Web", sans-serif;
}
```

---

## Gotchas & Lessons Learned

1. **Don't use React/Angular** — PCF controls should use vanilla DOM for smallest bundle size
2. **Bundle size matters** — MSAL.js adds ~800KB to the bundle; consider lazy-loading
3. **`updateView` is called often** — never do expensive DOM operations there
4. **Test harness ≠ D365** — always verify in a real D365 environment
5. **Publisher prefix required** — control name in D365 is `{prefix}_{namespace}.{controlName}`
6. **`external-service-usage`** — must declare every domain the control contacts
7. **File input reset** — always set `input.value = ""` after reading files
8. **AbortController** — use for cancellable uploads; clean up in `destroy()`
