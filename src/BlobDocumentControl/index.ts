import { IInputs, IOutputs } from "./generated/ManifestTypes";
import {
    PublicClientApplication,
    InteractionRequiredAuthError,
} from "@azure/msal-browser";

// ── Types ──────────────────────────────────────────────────────────────────

interface DocumentItem {
    documentId: string;
    fileName: string;
    fileExtension: string;
    fileSizeBytes: number;
    contentType: string;
    uploadedOn: string;
    uploadedBy: string | null;
}

type SortColumn = "name" | "size" | "date";
type MessageType = "success" | "error" | "info";

// ── BlobDocumentControl ───────────────────────────────────────────────────

export class BlobDocumentControl implements ComponentFramework.StandardControl<IInputs, IOutputs> {

    // PCF context
    private _container!: HTMLDivElement;
    private _context!: ComponentFramework.Context<IInputs>;

    // Config from manifest
    private _apiBaseUrl = "";
    private _apiScope = "";
    private _chunkThresholdBytes = 10 * 1024 * 1024; // 10 MB default
    private _allowedTypes: string[] = [".pdf", ".docx", ".xlsx", ".png", ".jpg"];
    private _minHeight = 400;

    // D365 record context
    private _entityName = "account";
    private _recordId = "";

    // UI state
    private _isMobile = false;
    private _currentDocs: DocumentItem[] = [];
    private _sortCol: SortColumn = "date";
    private _sortAsc = false;

    // DOM references
    private _root!: HTMLDivElement;
    private _statusArea!: HTMLDivElement;
    private _toolbar!: HTMLDivElement;
    private _searchInput!: HTMLInputElement;
    private _dropzone!: HTMLDivElement;
    private _progressArea!: HTMLDivElement;
    private _progressFill!: HTMLDivElement;
    private _progressPct!: HTMLSpanElement;
    private _progressFileName!: HTMLSpanElement;
    private _loadingSpinner!: HTMLDivElement;
    private _gridWrapper!: HTMLDivElement;
    private _tableBody!: HTMLTableSectionElement;
    private _thName!: HTMLTableCellElement;
    private _thSize!: HTMLTableCellElement;
    private _thDate!: HTMLTableCellElement;
    private _cardsWrapper!: HTMLDivElement;
    private _fileInput!: HTMLInputElement;
    private _signinOverlay!: HTMLDivElement;

    // MSAL
    private _msalInstance: PublicClientApplication | null = null;

    // Cleanup
    private _resizeObserver: ResizeObserver | null = null;
    private _abortController: AbortController | null = null;

    constructor() { /* empty */ }

    // ── Lifecycle ─────────────────────────────────────────────────────────

    public init(
        context: ComponentFramework.Context<IInputs>,
        _notifyOutputChanged: () => void,
        _state: ComponentFramework.Dictionary,
        container: HTMLDivElement,
    ): void {
        this._context = context;
        this._container = container;
        this._readConfig(context);
        this._buildUI();
        this._setupResizeObserver();
        this._setupDragDrop();
        void this._loadDocuments();
    }

    public updateView(context: ComponentFramework.Context<IInputs>): void {
        this._context = context;
        this._readConfig(context);
        const isDisabled = context.mode.isControlDisabled;
        this._root.classList.toggle("readonly", isDisabled);
    }

    public getOutputs(): IOutputs {
        return {};
    }

    public destroy(): void {
        if (this._resizeObserver) this._resizeObserver.disconnect();
        if (this._abortController) this._abortController.abort();
    }

    // ── Config ────────────────────────────────────────────────────────────

    private _readConfig(context: ComponentFramework.Context<IInputs>): void {
        const p = context.parameters;
        this._apiBaseUrl = (p.apiBaseUrl?.raw as string) || "";
        this._apiScope = (p.apiScope?.raw as string) || "";
        const threshMB = (p.chunkSizeThreshold?.raw as number) || 10;
        this._chunkThresholdBytes = threshMB * 1024 * 1024;
        const typesStr = (p.allowedFileTypes?.raw as string) || ".pdf,.docx,.xlsx,.png,.jpg";
        this._allowedTypes = typesStr.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
        this._minHeight = (p.minHeight?.raw as number) || 400;

        // Fallback for test harness where context.page is undefined
        const page = (context as unknown as { page?: { entityTypeName?: string; entityId?: string } }).page;
        this._entityName = page?.entityTypeName || "account";
        this._recordId = page?.entityId || "";

        if (this._root) {
            this._root.style.minHeight = `${this._minHeight}px`;
        }
    }

    // ── DOM Construction ──────────────────────────────────────────────────

    private _buildUI(): void {
        this._root = document.createElement("div");
        this._root.className = "blob-doc-control";
        this._root.style.minHeight = `${this._minHeight}px`;
        this._root.style.position = "relative";

        // Status area
        this._statusArea = document.createElement("div");
        this._statusArea.className = "status-area";
        this._root.appendChild(this._statusArea);

        // Toolbar
        this._buildToolbar();

        // Dropzone
        this._dropzone = document.createElement("div");
        this._dropzone.className = "dropzone";
        this._dropzone.textContent = "Drag and drop files here, or use the Upload button";
        this._root.appendChild(this._dropzone);

        // Progress area
        this._buildProgressArea();

        // Loading spinner
        this._loadingSpinner = document.createElement("div");
        this._loadingSpinner.className = "loading-spinner";
        const ring = document.createElement("div");
        ring.className = "spinner-ring";
        const spinnerText = document.createElement("span");
        spinnerText.textContent = "Loading...";
        this._loadingSpinner.appendChild(ring);
        this._loadingSpinner.appendChild(spinnerText);
        this._root.appendChild(this._loadingSpinner);

        // Grid wrapper (desktop table)
        this._buildGrid();

        // Cards wrapper (mobile)
        this._cardsWrapper = document.createElement("div");
        this._cardsWrapper.className = "cards-wrapper";
        this._root.appendChild(this._cardsWrapper);

        // Hidden file input
        this._fileInput = document.createElement("input");
        this._fileInput.type = "file";
        this._fileInput.style.display = "none";
        this._fileInput.addEventListener("change", () => {
            const file = this._fileInput.files?.[0];
            if (file) void this._processFile(file);
            this._fileInput.value = "";
        });
        this._root.appendChild(this._fileInput);

        // Sign-in overlay
        this._buildSignInOverlay();

        this._container.appendChild(this._root);
    }

    private _buildToolbar(): void {
        this._toolbar = document.createElement("div");
        this._toolbar.className = "toolbar";

        const left = document.createElement("div");
        left.className = "toolbar-left";

        const uploadBtn = document.createElement("button");
        uploadBtn.className = "btn-primary btn-upload";
        uploadBtn.textContent = "Upload";
        uploadBtn.addEventListener("click", () => this._fileInput.click());
        left.appendChild(uploadBtn);

        this._searchInput = document.createElement("input");
        this._searchInput.type = "search";
        this._searchInput.className = "search-input";
        this._searchInput.placeholder = "Search files...";
        this._searchInput.addEventListener("input", () => this._applyFilterAndRender());
        left.appendChild(this._searchInput);

        const right = document.createElement("div");
        right.className = "toolbar-right";

        const refreshBtn = document.createElement("button");
        refreshBtn.className = "btn-default";
        refreshBtn.textContent = "Refresh";
        refreshBtn.addEventListener("click", () => void this._loadDocuments());
        right.appendChild(refreshBtn);

        this._toolbar.appendChild(left);
        this._toolbar.appendChild(right);
        this._root.appendChild(this._toolbar);
    }

    private _buildProgressArea(): void {
        this._progressArea = document.createElement("div");
        this._progressArea.className = "progress-area hidden";

        const label = document.createElement("div");
        label.className = "progress-label";
        const labelLeft = document.createElement("span");
        labelLeft.textContent = "Uploading...";
        this._progressPct = document.createElement("span");
        label.appendChild(labelLeft);
        label.appendChild(this._progressPct);

        const wrap = document.createElement("div");
        wrap.className = "progress-bar-wrap";
        this._progressFill = document.createElement("div");
        this._progressFill.className = "progress-bar-fill";
        wrap.appendChild(this._progressFill);

        const controls = document.createElement("div");
        controls.className = "progress-controls";
        this._progressFileName = document.createElement("span");
        this._progressFileName.style.fontSize = "12px";
        this._progressFileName.style.color = "var(--text-secondary)";
        controls.appendChild(this._progressFileName);

        const cancelBtn = document.createElement("button");
        cancelBtn.className = "btn-cancel";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", () => {
            if (this._abortController) this._abortController.abort();
        });
        controls.appendChild(cancelBtn);

        this._progressArea.appendChild(label);
        this._progressArea.appendChild(wrap);
        this._progressArea.appendChild(controls);
        this._root.appendChild(this._progressArea);
    }

    private _buildGrid(): void {
        this._gridWrapper = document.createElement("div");
        this._gridWrapper.className = "grid-wrapper";

        const table = document.createElement("table");
        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");

        const thIcon = document.createElement("th");
        thIcon.className = "col-icon";
        headerRow.appendChild(thIcon);

        this._thName = document.createElement("th");
        this._thName.className = "col-name sortable";
        this._thName.textContent = "Name";
        this._thName.addEventListener("click", () => this._toggleSort("name"));
        headerRow.appendChild(this._thName);

        this._thSize = document.createElement("th");
        this._thSize.className = "col-size sortable";
        this._thSize.textContent = "Size";
        this._thSize.addEventListener("click", () => this._toggleSort("size"));
        headerRow.appendChild(this._thSize);

        this._thDate = document.createElement("th");
        this._thDate.className = "col-date sortable sort-desc";
        this._thDate.textContent = "Date";
        this._thDate.addEventListener("click", () => this._toggleSort("date"));
        headerRow.appendChild(this._thDate);

        const thBy = document.createElement("th");
        thBy.className = "col-by";
        thBy.textContent = "Uploaded By";
        headerRow.appendChild(thBy);

        const thActions = document.createElement("th");
        thActions.className = "col-actions";
        thActions.textContent = "Actions";
        headerRow.appendChild(thActions);

        thead.appendChild(headerRow);
        table.appendChild(thead);

        this._tableBody = document.createElement("tbody");
        table.appendChild(this._tableBody);
        this._gridWrapper.appendChild(table);
        this._root.appendChild(this._gridWrapper);
    }

    private _buildSignInOverlay(): void {
        this._signinOverlay = document.createElement("div");
        this._signinOverlay.className = "signin-overlay hidden";

        const card = document.createElement("div");
        card.className = "signin-card";

        const icon = document.createElement("div");
        icon.className = "signin-icon";
        icon.textContent = "\uD83D\uDD12";

        const msg = document.createElement("p");
        msg.textContent = "Sign in to access your documents";

        const btn = document.createElement("button");
        btn.className = "signin-btn";
        btn.textContent = "Sign In";
        btn.addEventListener("click", () => void this._signIn());

        card.appendChild(icon);
        card.appendChild(msg);
        card.appendChild(btn);
        this._signinOverlay.appendChild(card);
        this._root.appendChild(this._signinOverlay);
    }

    // ── Resize Observer ───────────────────────────────────────────────────

    private _setupResizeObserver(): void {
        this._resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const width = entry.contentRect.width;
                const wasMobile = this._isMobile;
                this._isMobile = width <= 480;
                if (wasMobile !== this._isMobile) {
                    this._root.classList.toggle("mobile", this._isMobile);
                    this._applyFilterAndRender();
                }
            }
        });
        this._resizeObserver.observe(this._root);
    }

    // ── Drag and Drop ─────────────────────────────────────────────────────

    private _setupDragDrop(): void {
        this._dropzone.addEventListener("dragover", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this._dropzone.classList.add("drag-over");
        });
        this._dropzone.addEventListener("dragleave", (e) => {
            e.stopPropagation();
            this._dropzone.classList.remove("drag-over");
        });
        this._dropzone.addEventListener("drop", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this._dropzone.classList.remove("drag-over");
            const file = e.dataTransfer?.files[0];
            if (file) void this._processFile(file);
        });
    }

    // ── MSAL Authentication ───────────────────────────────────────────────

    private async _ensureMsal(): Promise<PublicClientApplication> {
        if (!this._msalInstance) {
            // NOTE: Update these values to match your Azure AD App Registration before deploying.
            const redirectUri =
                "https://TBD_ORG.crm.dynamics.com/WebResources/hsl_/auth_callback.html";

            this._msalInstance = new PublicClientApplication({
                auth: {
                    clientId: "TBD_CLIENT_ID",
                    authority: "https://login.microsoftonline.com/TBD_TENANT_ID",
                    redirectUri,
                },
                cache: {
                    cacheLocation: "localStorage",
                },
            });

            await this._msalInstance.initialize();
            try { await this._msalInstance.handleRedirectPromise(); } catch { /* ignore */ }
        }
        return this._msalInstance;
    }

    private _getLoginHint(): string | undefined {
        try {
            const userSettings = (this._context as unknown as Record<string, unknown>).userSettings as Record<string, unknown> | undefined;
            const userName = userSettings?.userName as string | undefined;
            if (userName?.includes("@")) return userName;

            const xrm = (window as unknown as Record<string, unknown>).Xrm as Record<string, unknown> | undefined;
            const utility = xrm?.Utility as Record<string, unknown> | undefined;
            const getCtx = utility?.getGlobalContext as (() => Record<string, unknown>) | undefined;
            const ctx = getCtx?.();
            const ctxUserSettings = ctx?.userSettings as Record<string, unknown> | undefined;
            const login = ctxUserSettings?.userName as string | undefined;
            if (login?.includes("@")) return login;
        } catch { /* ignore */ }
        return undefined;
    }

    private async _getAccessToken(): Promise<string> {
        const msal = await this._ensureMsal();
        const scopes = [this._apiScope || "TBD_API_SCOPE"];
        const accounts = msal.getAllAccounts();

        // Tier 1: Silent from cache
        if (accounts.length > 0) {
            try {
                const result = await msal.acquireTokenSilent({ scopes, account: accounts[0] });
                return result.accessToken;
            } catch (e) {
                if (!(e instanceof InteractionRequiredAuthError)) throw e;
            }
        }

        // Tier 2: SSO silent — uses hidden iframe + existing D365 Azure AD session
        try {
            const hint = this._getLoginHint();
            const ssoRequest: { scopes: string[]; loginHint?: string } = { scopes };
            if (hint) ssoRequest.loginHint = hint;
            const result = await msal.ssoSilent(ssoRequest);
            return result.accessToken;
        } catch { /* fall through to overlay */ }

        // Tier 3: User interaction required — show sign-in overlay
        throw new Error("SIGN_IN_REQUIRED");
    }

    private async _signIn(): Promise<void> {
        try {
            const msal = await this._ensureMsal();
            const scopes = [this._apiScope || "TBD_API_SCOPE"];
            const hint = this._getLoginHint();

            const result = await msal.acquireTokenPopup({
                scopes,
                loginHint: hint,
                prompt: hint ? "none" : "select_account",
            });

            if (result.accessToken) {
                this._hideSignInOverlay();
                void this._loadDocuments();
            }
        } catch (e: unknown) {
            const err = e as { errorCode?: string; errorMessage?: string; message?: string };
            const code = err?.errorCode || "";

            if (code === "popup_window_error" || code === "empty_window_error") {
                this._showMessage("Popup blocked. Allow popups for this site.", "error");
            } else if (code === "user_cancelled") {
                // Intentionally silent
            } else if (code === "interaction_in_progress") {
                this._showMessage("A sign-in is already in progress.", "info");
            } else if (code === "consent_required" || code === "interaction_required") {
                try {
                    const msal2 = await this._ensureMsal();
                    const r2 = await msal2.acquireTokenPopup({
                        scopes: [this._apiScope || "TBD_API_SCOPE"],
                        prompt: "consent",
                    });
                    if (r2.accessToken) {
                        this._hideSignInOverlay();
                        void this._loadDocuments();
                    }
                } catch { /* secondary failure silenced */ }
            } else if (code === "timed_out") {
                this._showMessage("Sign-in timed out. Check redirect URI configuration.", "error");
            } else {
                const msg = err?.errorMessage || err?.message || "unknown error";
                this._showMessage(`Sign-in failed [${code}]: ${msg}`, "error");
            }
        }
    }

    private _showSignInOverlay(): void {
        this._signinOverlay.classList.remove("hidden");
    }

    private _hideSignInOverlay(): void {
        this._signinOverlay.classList.add("hidden");
    }

    // ── Document List ─────────────────────────────────────────────────────

    private async _loadDocuments(): Promise<void> {
        this._showLoading(true);
        try {
            const token = await this._getAccessToken();
            const url = `${this._apiBaseUrl}/api/documents/list?entityName=${encodeURIComponent(this._entityName)}&recordId=${encodeURIComponent(this._recordId)}`;
            const response = await fetch(url, {
                headers: { Authorization: `Bearer ${token}` },
            });

            if (!response.ok) {
                this._showMessage(this._httpErrorMessage(response.status), "error");
                return;
            }

            const data = await response.json() as { documents?: DocumentItem[]; Documents?: DocumentItem[] };
            this._currentDocs = data.documents ?? data.Documents ?? [];
            this._applyFilterAndRender();
        } catch (e: unknown) {
            const err = e as Error;
            if (err.message === "SIGN_IN_REQUIRED") {
                this._showSignInOverlay();
            } else {
                this._showMessage("Unable to load documents. Please try again.", "error");
            }
        } finally {
            this._showLoading(false);
        }
    }

    private _applyFilterAndRender(): void {
        const query = this._searchInput?.value.trim().toLowerCase() ?? "";
        let filtered = query
            ? this._currentDocs.filter((d) => d.fileName.toLowerCase().includes(query))
            : [...this._currentDocs];

        filtered = this._sortDocs(filtered);

        if (this._isMobile) {
            this._renderCards(filtered);
        } else {
            this._renderGrid(filtered);
        }
        this._updateSortHeaders();
    }

    private _sortDocs(docs: DocumentItem[]): DocumentItem[] {
        return [...docs].sort((a, b) => {
            let cmp = 0;
            if (this._sortCol === "name") {
                cmp = a.fileName.localeCompare(b.fileName);
            } else if (this._sortCol === "size") {
                cmp = a.fileSizeBytes - b.fileSizeBytes;
            } else {
                cmp = new Date(a.uploadedOn).getTime() - new Date(b.uploadedOn).getTime();
            }
            return this._sortAsc ? cmp : -cmp;
        });
    }

    private _toggleSort(col: SortColumn): void {
        if (this._sortCol === col) {
            this._sortAsc = !this._sortAsc;
        } else {
            this._sortCol = col;
            this._sortAsc = true;
        }
        this._applyFilterAndRender();
    }

    private _updateSortHeaders(): void {
        const headers: [HTMLTableCellElement, SortColumn][] = [
            [this._thName, "name"],
            [this._thSize, "size"],
            [this._thDate, "date"],
        ];
        for (const [th, col] of headers) {
            th.classList.remove("sort-asc", "sort-desc");
            if (this._sortCol === col) {
                th.classList.add(this._sortAsc ? "sort-asc" : "sort-desc");
            }
        }
    }

    private _renderGrid(docs: DocumentItem[]): void {
        this._tableBody.innerHTML = "";
        if (docs.length === 0) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 6;
            cell.appendChild(this._createEmptyState());
            row.appendChild(cell);
            this._tableBody.appendChild(row);
            return;
        }

        for (const doc of docs) {
            const row = document.createElement("tr");

            const tdIcon = document.createElement("td");
            tdIcon.className = "col-icon file-icon";
            tdIcon.textContent = this._fileIcon(doc.fileExtension || doc.fileName);
            row.appendChild(tdIcon);

            const tdName = document.createElement("td");
            tdName.className = "col-name";
            tdName.title = doc.fileName;
            tdName.textContent = doc.fileName;
            row.appendChild(tdName);

            const tdSize = document.createElement("td");
            tdSize.className = "col-size";
            tdSize.textContent = this._formatSize(doc.fileSizeBytes);
            row.appendChild(tdSize);

            const tdDate = document.createElement("td");
            tdDate.className = "col-date";
            tdDate.textContent = this._formatDate(doc.uploadedOn);
            row.appendChild(tdDate);

            const tdBy = document.createElement("td");
            tdBy.className = "col-by";
            tdBy.textContent = doc.uploadedBy ?? "";
            row.appendChild(tdBy);

            const tdActions = document.createElement("td");
            tdActions.className = "col-actions";
            tdActions.appendChild(this._actionBtn("Download", () => void this._downloadDocument(doc)));
            tdActions.appendChild(this._actionBtn("Preview", () => void this._previewDocument(doc)));
            row.appendChild(tdActions);

            this._tableBody.appendChild(row);
        }
    }

    private _renderCards(docs: DocumentItem[]): void {
        this._cardsWrapper.innerHTML = "";
        if (docs.length === 0) {
            this._cardsWrapper.appendChild(this._createEmptyState());
            return;
        }

        for (const doc of docs) {
            const card = document.createElement("div");
            card.className = "doc-card";

            const iconEl = document.createElement("div");
            iconEl.className = "card-icon";
            iconEl.textContent = this._fileIcon(doc.fileExtension || doc.fileName);
            card.appendChild(iconEl);

            const body = document.createElement("div");
            body.className = "card-body";
            const name = document.createElement("div");
            name.className = "card-name";
            name.title = doc.fileName;
            name.textContent = doc.fileName;
            const meta = document.createElement("div");
            meta.className = "card-meta";
            meta.textContent = `${this._formatSize(doc.fileSizeBytes)} - ${this._formatDate(doc.uploadedOn)}`;
            body.appendChild(name);
            body.appendChild(meta);
            card.appendChild(body);

            // Overflow menu for mobile actions
            const actionsWrap = document.createElement("div");
            actionsWrap.className = "card-actions";

            const menuBtn = document.createElement("button");
            menuBtn.className = "btn-icon";
            menuBtn.textContent = "...";
            menuBtn.setAttribute("aria-label", "Actions");

            const menu = document.createElement("div");
            menu.className = "overflow-menu";

            const dlBtn = document.createElement("button");
            dlBtn.textContent = "Download";
            dlBtn.addEventListener("click", () => {
                menu.classList.remove("open");
                void this._downloadDocument(doc);
            });

            const pvBtn = document.createElement("button");
            pvBtn.textContent = "Preview";
            pvBtn.addEventListener("click", () => {
                menu.classList.remove("open");
                void this._previewDocument(doc);
            });

            menu.appendChild(dlBtn);
            menu.appendChild(pvBtn);

            menuBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const isOpen = menu.classList.contains("open");
                // Close all other menus
                document.querySelectorAll(".overflow-menu.open").forEach((m) => m.classList.remove("open"));
                if (!isOpen) menu.classList.add("open");
            });

            actionsWrap.appendChild(menuBtn);
            actionsWrap.appendChild(menu);
            card.appendChild(actionsWrap);

            this._cardsWrapper.appendChild(card);
        }

        // Close menus on outside click
        document.addEventListener("click", () => {
            document.querySelectorAll(".overflow-menu.open").forEach((m) => m.classList.remove("open"));
        });
    }

    private _createEmptyState(): HTMLDivElement {
        const emptyDiv = document.createElement("div");
        emptyDiv.className = "empty-state";
        const icon = document.createElement("div");
        icon.className = "empty-icon";
        icon.textContent = "\uD83D\uDCC2";
        const text = document.createElement("span");
        text.textContent = "No documents found";
        emptyDiv.appendChild(icon);
        emptyDiv.appendChild(text);
        return emptyDiv;
    }

    private _actionBtn(label: string, handler: () => void): HTMLButtonElement {
        const btn = document.createElement("button");
        btn.className = "btn-icon";
        btn.textContent = label;
        btn.addEventListener("click", handler);
        return btn;
    }

    // ── Loading ───────────────────────────────────────────────────────────

    private _showLoading(show: boolean): void {
        this._loadingSpinner.classList.toggle("hidden", !show);
        this._gridWrapper.style.display = show ? "none" : "";
        this._cardsWrapper.style.display = show ? "none" : "";
    }

    // ── Upload ────────────────────────────────────────────────────────────

    private async _processFile(file: File): Promise<void> {
        // Validate extension
        const ext = "." + (file.name.split(".").pop() ?? "").toLowerCase();
        if (!this._allowedTypes.includes(ext)) {
            const allowed = this._allowedTypes.join(", ");
            this._showMessage(`This file type is not allowed. Permitted types: ${allowed}`, "error");
            return;
        }

        // Validate size (1 GB max)
        const ONE_GB = 1024 * 1024 * 1024;
        if (file.size > ONE_GB) {
            this._showMessage(
                "The selected file exceeds the maximum allowed size of 1 GB. Please select a smaller file.",
                "error",
            );
            return;
        }

        if (file.size <= this._chunkThresholdBytes) {
            await this._uploadSingle(file);
        } else {
            await this._uploadChunked(file);
        }
    }

    private async _uploadSingle(file: File): Promise<void> {
        this._showProgress(0, file.name);
        this._abortController = new AbortController();

        try {
            const token = await this._getAccessToken();
            const form = new FormData();
            form.append("file", file);
            form.append("entityName", this._entityName);
            form.append("recordId", this._recordId);
            form.append("fileName", file.name);

            const response = await fetch(`${this._apiBaseUrl}/api/documents/upload`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                body: form,
                signal: this._abortController.signal,
            });

            if (!response.ok) {
                this._showMessage(this._httpErrorMessage(response.status), "error");
                return;
            }

            this._showProgress(100, file.name);
            this._showMessage("File uploaded successfully.", "success");
            void this._loadDocuments();
        } catch (e: unknown) {
            const err = e as Error;
            if (err.name === "AbortError") {
                this._showMessage("Upload cancelled.", "info");
            } else if (err.message === "SIGN_IN_REQUIRED") {
                this._showSignInOverlay();
            } else {
                this._showMessage("Upload failed. Please try again.", "error");
            }
        } finally {
            setTimeout(() => this._hideProgress(), 1000);
            this._abortController = null;
        }
    }

    private async _uploadChunked(file: File): Promise<void> {
        this._showProgress(0, file.name);
        this._abortController = new AbortController();

        try {
            const token = await this._getAccessToken();
            const totalChunks = Math.ceil(file.size / this._chunkThresholdBytes);

            // Step 1: Initiate upload session
            const initResp = await fetch(`${this._apiBaseUrl}/api/documents/upload/initiate`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    entityName: this._entityName,
                    recordId: this._recordId,
                    fileName: file.name,
                    totalSizeBytes: file.size,
                    totalChunks,
                }),
                signal: this._abortController.signal,
            });

            if (!initResp.ok) {
                this._showMessage(this._httpErrorMessage(initResp.status), "error");
                return;
            }

            const initData = await initResp.json() as { uploadSessionId: string };
            const sessionId = initData.uploadSessionId;

            // Step 2: Upload chunks sequentially with retry
            let uploadedBytes = 0;
            for (let i = 0; i < totalChunks; i++) {
                if (this._abortController.signal.aborted) {
                    this._showMessage("Upload cancelled.", "info");
                    return;
                }

                const start = i * this._chunkThresholdBytes;
                const end = Math.min(start + this._chunkThresholdBytes, file.size);
                const chunk = file.slice(start, end);

                await this._uploadChunkWithRetry(sessionId, i, chunk, token);

                uploadedBytes += chunk.size;
                this._showProgress(Math.round((uploadedBytes / file.size) * 100), file.name);
            }

            // Step 3: Commit
            const commitResp = await fetch(`${this._apiBaseUrl}/api/documents/upload/commit`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ uploadSessionId: sessionId }),
                signal: this._abortController.signal,
            });

            if (!commitResp.ok) {
                this._showMessage(this._httpErrorMessage(commitResp.status), "error");
                return;
            }

            this._showProgress(100, file.name);
            this._showMessage("File uploaded successfully.", "success");
            void this._loadDocuments();
        } catch (e: unknown) {
            const err = e as Error;
            if (err.name === "AbortError") {
                this._showMessage("Upload cancelled.", "info");
            } else if (err.message === "SIGN_IN_REQUIRED") {
                this._showSignInOverlay();
            } else {
                this._showMessage("Upload failed. Please try again.", "error");
            }
        } finally {
            setTimeout(() => this._hideProgress(), 1000);
            this._abortController = null;
        }
    }

    private async _uploadChunkWithRetry(
        sessionId: string,
        chunkIndex: number,
        chunk: Blob,
        token: string,
        attempt = 0,
    ): Promise<void> {
        try {
            const form = new FormData();
            form.append("uploadSessionId", sessionId);
            form.append("chunkIndex", String(chunkIndex));
            form.append("chunk", chunk);

            const resp = await fetch(`${this._apiBaseUrl}/api/documents/upload/chunk`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                body: form,
                signal: this._abortController?.signal,
            });

            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}`);
            }
        } catch (e: unknown) {
            const err = e as Error;
            if (err.name === "AbortError") throw err;
            if (attempt >= 2) {
                throw new Error(`Chunk ${chunkIndex} failed after 3 attempts: ${err.message}`);
            }
            const delayMs = Math.pow(2, attempt + 1) * 1000; // 2s, 4s, 8s
            await new Promise((r) => setTimeout(r, delayMs));
            await this._uploadChunkWithRetry(sessionId, chunkIndex, chunk, token, attempt + 1);
        }
    }

    private _showProgress(percent: number, fileName: string): void {
        this._progressArea.classList.remove("hidden");
        this._progressFill.style.width = `${percent}%`;
        this._progressPct.textContent = `${percent}%`;
        this._progressFileName.textContent = fileName;
    }

    private _hideProgress(): void {
        this._progressArea.classList.add("hidden");
        this._progressFill.style.width = "0%";
    }

    // ── Download ──────────────────────────────────────────────────────────

    private async _downloadDocument(doc: DocumentItem): Promise<void> {
        try {
            const token = await this._getAccessToken();
            const response = await fetch(
                `${this._apiBaseUrl}/api/documents/download/${encodeURIComponent(doc.documentId)}`,
                { headers: { Authorization: `Bearer ${token}` } },
            );

            if (!response.ok) {
                this._showMessage(this._httpErrorMessage(response.status), "error");
                return;
            }

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = doc.fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (e: unknown) {
            const err = e as Error;
            if (err.message === "SIGN_IN_REQUIRED") {
                this._showSignInOverlay();
            } else {
                this._showMessage("Download failed. Please try again.", "error");
            }
        }
    }

    // ── Preview ───────────────────────────────────────────────────────────

    private async _previewDocument(doc: DocumentItem): Promise<void> {
        const MAX_PREVIEW_BYTES = 50 * 1024 * 1024; // 50 MB
        if (doc.fileSizeBytes > MAX_PREVIEW_BYTES) {
            this._showMessage("This file is too large to preview. Use the Download button instead.", "info");
            return;
        }

        const rawExt = doc.fileExtension
            ? (doc.fileExtension.startsWith(".") ? doc.fileExtension : "." + doc.fileExtension)
            : "." + (doc.fileName.split(".").pop() ?? "");
        const ext = rawExt.toLowerCase();
        const isPdf = ext === ".pdf";
        const isImage = [".jpg", ".jpeg", ".png", ".gif", ".webp"].includes(ext);

        if (!isPdf && !isImage) {
            this._showMessage(
                "Preview is not available for this file type. Use the Download button to open it.",
                "info",
            );
            return;
        }

        try {
            const token = await this._getAccessToken();
            const response = await fetch(
                `${this._apiBaseUrl}/api/documents/download/${encodeURIComponent(doc.documentId)}`,
                { headers: { Authorization: `Bearer ${token}` } },
            );

            if (!response.ok) {
                this._showMessage(this._httpErrorMessage(response.status), "error");
                return;
            }

            const blob = await response.blob();
            const blobUrl = URL.createObjectURL(blob);
            this._showPreviewModal(doc.fileName, blobUrl, isPdf, isImage);
        } catch (e: unknown) {
            const err = e as Error;
            if (err.message === "SIGN_IN_REQUIRED") {
                this._showSignInOverlay();
            } else {
                this._showMessage("Preview failed. Please try again.", "error");
            }
        }
    }

    private _showPreviewModal(title: string, blobUrl: string, isPdf: boolean, isImage: boolean): void {
        const overlay = document.createElement("div");
        overlay.className = "preview-overlay";

        const panel = document.createElement("div");
        panel.className = "preview-panel";
        panel.addEventListener("click", (e) => e.stopPropagation());

        const header = document.createElement("div");
        header.className = "preview-header";

        const titleEl = document.createElement("div");
        titleEl.className = "preview-title";
        titleEl.textContent = title;

        const closeBtn = document.createElement("button");
        closeBtn.className = "preview-close";
        closeBtn.textContent = "\u00D7";
        closeBtn.setAttribute("aria-label", "Close preview");

        header.appendChild(titleEl);
        header.appendChild(closeBtn);
        panel.appendChild(header);

        const body = document.createElement("div");
        body.className = "preview-body";

        if (isPdf) {
            const iframe = document.createElement("iframe");
            iframe.src = blobUrl;
            iframe.title = title;
            body.appendChild(iframe);
        } else if (isImage) {
            const img = document.createElement("img");
            img.src = blobUrl;
            img.alt = title;
            body.appendChild(img);
        }

        panel.appendChild(body);
        overlay.appendChild(panel);

        const cleanup = (): void => {
            URL.revokeObjectURL(blobUrl);
            overlay.remove();
            document.removeEventListener("keydown", escHandler);
        };

        const escHandler = (e: KeyboardEvent): void => {
            if (e.key === "Escape") cleanup();
        };

        closeBtn.addEventListener("click", cleanup);
        overlay.addEventListener("click", cleanup);
        document.addEventListener("keydown", escHandler);
        document.body.appendChild(overlay);
    }

    // ── Error Handling ────────────────────────────────────────────────────

    private _showMessage(text: string, type: MessageType): void {
        const bar = document.createElement("div");
        bar.className = `messagebar ${type}`;

        const span = document.createElement("span");
        span.className = "msg-text";
        span.textContent = text;

        const dismiss = document.createElement("button");
        dismiss.className = "btn-dismiss";
        dismiss.textContent = "\u00D7";
        dismiss.setAttribute("aria-label", "Dismiss");
        dismiss.addEventListener("click", () => bar.remove());

        bar.appendChild(span);
        bar.appendChild(dismiss);
        this._statusArea.appendChild(bar);

        if (type === "success") {
            setTimeout(() => bar.remove(), 5000);
        }
    }

    private _httpErrorMessage(status: number): string {
        switch (status) {
            case 401: return "Your session has expired. Please sign in again to continue.";
            case 403: return "You do not have permission to perform this action. Contact your administrator.";
            case 404: return "This document could not be found. It may have been moved or deleted.";
            case 500:
            case 503: return "Something went wrong on the server. Please try again in a moment.";
            default: return `An error occurred (HTTP ${status}). Please try again.`;
        }
    }

    // ── Helpers ───────────────────────────────────────────────────────────

    private _formatSize(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }

    private _formatDate(dateStr: string): string {
        if (!dateStr) return "";
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return dateStr;
        return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    }

    private _fileIcon(extOrName: string): string {
        const ext = extOrName.startsWith(".")
            ? extOrName.toLowerCase()
            : "." + (extOrName.split(".").pop() ?? "").toLowerCase();
        const map: Record<string, string> = {
            ".pdf": "\uD83D\uDCC4",
            ".docx": "\uD83D\uDCDD",
            ".doc": "\uD83D\uDCDD",
            ".xlsx": "\uD83D\uDCCA",
            ".xls": "\uD83D\uDCCA",
            ".pptx": "\uD83D\uDCCB",
            ".ppt": "\uD83D\uDCCB",
            ".png": "\uD83D\uDDBC\uFE0F",
            ".jpg": "\uD83D\uDDBC\uFE0F",
            ".jpeg": "\uD83D\uDDBC\uFE0F",
            ".gif": "\uD83D\uDDBC\uFE0F",
            ".webp": "\uD83D\uDDBC\uFE0F",
            ".zip": "\uD83D\uDDDC\uFE0F",
            ".txt": "\uD83D\uDCC3",
            ".csv": "\uD83D\uDCCA",
        };
        return map[ext] ?? "\uD83D\uDCCE";
    }
}

