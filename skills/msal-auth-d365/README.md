# MSAL Authentication in D365 PCF Controls

A reference guide for implementing Azure AD authentication using MSAL.js v5+ inside PowerApps Component Framework (PCF) controls running in Dynamics 365 CE.

---

## Overview

PCF controls in D365 need their own auth tokens to call external APIs. D365's built-in auth (`Xrm.WebApi`) only works for Dataverse — for custom Azure APIs, you need MSAL.js.

**Architecture:**
```
PCF Control (MSAL.js) → Bearer token → Azure Functions API → Azure Blob Storage
```

---

## Installation

```bash
npm install @azure/msal-browser
```

Import in your control:
```typescript
import { PublicClientApplication, InteractionRequiredAuthError } from "@azure/msal-browser";
```

---

## MSAL Configuration

```typescript
private _msalInstance: PublicClientApplication | null = null;

private async _ensureMsal(): Promise<PublicClientApplication> {
    if (!this._msalInstance) {
        // CRITICAL: Use a lightweight web resource URL as redirect — NOT the D365 main page
        const redirectUri = "https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html";

        this._msalInstance = new PublicClientApplication({
            auth: {
                clientId: "<your-client-id>",
                authority: "https://login.microsoftonline.com/<your-tenant-id>",
                redirectUri
            },
            cache: {
                cacheLocation: "localStorage"  // Persist across page reloads
            }
        });
        await this._msalInstance.initialize();
        // Handle stale redirect state (required for MSAL v5)
        try { await this._msalInstance.handleRedirectPromise(); } catch { /* ignore */ }
    }
    return this._msalInstance;
}
```

### Critical: Why NOT Use `window.location.origin` as Redirect URI

In D365, `window.location.origin` is `https://<org>.crm.dynamics.com`. When MSAL's popup redirects there, D365's full application loads in the popup — its JavaScript changes the URL hash before MSAL can read the auth code, causing a `timed_out` error.

**Solution:** Create a lightweight web resource (see [Redirect Bridge](#redirect-bridge-web-resource)) that captures the auth code without loading D365.

---

## Token Acquisition Strategy (3-Tier)

```typescript
private async _getAccessToken(): Promise<string> {
    const msal = await this._ensureMsal();
    const accounts = msal.getAllAccounts();
    const scopes = ["api://<client-id>/access_as_user"];

    // Tier 1: Silent token from cache (fastest — no network call)
    if (accounts.length > 0) {
        try {
            const result = await msal.acquireTokenSilent({
                scopes,
                account: accounts[0]
            });
            return result.accessToken;
        } catch (e) {
            if (!(e instanceof InteractionRequiredAuthError)) throw e;
        }
    }

    // Tier 2: SSO Silent — uses hidden iframe + existing D365 Azure AD session
    try {
        const loginHint = this._getLoginHint();
        const ssoRequest: any = { scopes };
        if (loginHint) ssoRequest.loginHint = loginHint;
        const result = await msal.ssoSilent(ssoRequest);
        return result.accessToken;
    } catch {
        // SSO failed — need interactive sign-in
    }

    // Tier 3: Require user interaction
    throw new Error("SIGN_IN_REQUIRED");
}
```

### Getting the Login Hint

Extract the user's email from D365 context to enable SSO Silent:

```typescript
private _getLoginHint(): string | undefined {
    try {
        // PCF context
        const userName = (this._context as any).userSettings?.userName;
        if (userName?.includes("@")) return userName;

        // Xrm global context
        const xrm = (window as any).Xrm;
        const login = xrm?.Utility?.getGlobalContext()?.userSettings?.userName;
        if (login?.includes("@")) return login;
    } catch { /* ignore */ }
    return undefined;
}
```

---

## Interactive Sign-In (Popup Flow)

```typescript
private async _signIn(): Promise<void> {
    try {
        const msal = await this._ensureMsal();
        const loginHint = this._getLoginHint();

        // acquireTokenPopup = login + token in one popup
        const result = await msal.acquireTokenPopup({
            scopes: ["api://<client-id>/access_as_user"],
            loginHint,
            prompt: loginHint ? "none" : "select_account"
        });

        if (result.accessToken) {
            this._hideSignInOverlay();
            await this._loadData();
        }
    } catch (e: any) {
        const code = e?.errorCode || "";
        const msg = e?.errorMessage || e?.message || "";

        if (code === "popup_window_error" || code === "empty_window_error") {
            this._showError("Popup blocked. Allow popups for this site.");
        } else if (code === "user_cancelled") {
            // User closed popup — do nothing
        } else if (code === "interaction_in_progress") {
            this._showError("A sign-in is already in progress.");
        } else if (code === "consent_required" || code === "interaction_required") {
            // Retry with explicit consent prompt
            await msal.acquireTokenPopup({ scopes, prompt: "consent" });
        } else if (code === "timed_out") {
            this._showError("Sign-in timed out. Check redirect URI configuration.");
        } else {
            this._showError(`Sign-in failed [${code}]: ${msg}`);
        }
    }
}
```

### Sign-In Overlay UI

Show a sign-in overlay when `SIGN_IN_REQUIRED` is thrown:

```typescript
private _showSignInOverlay(): void {
    const overlay = document.createElement("div");
    overlay.className = "signin-overlay";

    const card = document.createElement("div");
    card.className = "signin-card";
    card.innerHTML = `<div class="signin-icon">🔒</div>
                      <p>Sign in to access your documents</p>`;

    const btn = document.createElement("button");
    btn.className = "signin-btn";
    btn.textContent = "Sign In";
    btn.addEventListener("click", () => this._signIn());
    card.appendChild(btn);
    overlay.appendChild(card);

    this._root.appendChild(overlay);
}
```

---

## Redirect Bridge (Web Resource) — CRITICAL FOR MSAL v5

### Why It's Needed

MSAL v5 uses `BroadcastChannel` (not URL polling) to communicate between the popup and parent window. The popup redirect page **must** include MSAL's redirect bridge script to forward the auth response.

Without this bridge:
- Popup opens → user authenticates → Azure AD redirects to redirect URI
- Page loads but **doesn't send the auth code back** to the parent
- Parent MSAL times out → `timed_out` error

### Creating the Web Resource

1. **Copy the bridge script** from your `node_modules`:
   ```
   node_modules/@azure/msal-browser/lib/redirect-bridge/msal-redirect-bridge.min.js
   ```

2. **Create `auth_callback.html`**:
   ```html
   <!DOCTYPE html>
   <html>
   <head><title>Authenticating...</title></head>
   <body>
   <p>Completing sign-in, please wait...</p>
   <script>
   /* Paste contents of msal-redirect-bridge.min.js here */
   </script>
   <script>
   if (typeof msalRedirectBridge !== 'undefined' &&
       msalRedirectBridge.broadcastResponseToMainFrame) {
       msalRedirectBridge.broadcastResponseToMainFrame().catch(function(e) {
           document.body.innerHTML = '<p>Authentication error: ' + (e.message || e) + '</p>';
       });
   }
   </script>
   </body>
   </html>
   ```

3. **Deploy as a D365 Web Resource** via Dataverse API:
   ```powershell
   $html = Get-Content "auth_callback.html" -Raw
   $base64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($html))

   # Create web resource
   Invoke-RestMethod -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/webresourceset" `
       -Method POST `
       -Headers @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" } `
       -Body (@{
           name = "<prefix>_/auth_callback.html"
           displayname = "Auth Callback"
           content = $base64
           webresourcetype = 1  # HTML
       } | ConvertTo-Json)

   # Publish
   Invoke-RestMethod -Uri "https://<org>.crm.dynamics.com/api/data/v9.2/PublishXml" `
       -Method POST `
       -Headers @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" } `
       -Body (@{
           ParameterXml = "<importexportxml><webresources><webresource>{$webResId}</webresource></webresources></importexportxml>"
       } | ConvertTo-Json)
   ```

4. **Register the URL as a SPA redirect URI** in Azure AD App Registration:
   ```
   https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html
   ```

### How the Bridge Works

1. Azure AD redirects popup to: `https://<org>.../auth_callback.html#code=xxx&state=yyy`
2. Bridge script parses the URL hash
3. Extracts `state` → decodes to get `libraryState.id`
4. Creates `new BroadcastChannel(libraryState.id)`
5. Posts `{ v: 1, payload: "#code=xxx&state=yyy..." }`
6. Parent MSAL receives via its matching BroadcastChannel listener
7. Popup attempts `window.close()`

---

## Token Caching

With `cacheLocation: "localStorage"`, MSAL stores:

| Item | Lifetime | Purpose |
|------|----------|---------|
| Access token | ~1 hour | API authorization |
| Refresh token | Days/weeks | Silent token renewal |
| ID token | ~1 hour | User identity |
| Account info | Until cleared | `getAllAccounts()` |

**Behavior after first sign-in:**
- Page reload → `acquireTokenSilent()` succeeds (uses refresh token) → no popup
- New browser tab → same localStorage → silent token works
- Token expired → `acquireTokenSilent()` auto-refreshes using refresh token
- Refresh token expired → `InteractionRequiredAuthError` → shows sign-in overlay

---

## Azure AD App Registration Requirements

### Required Settings

| Setting | Value | Why |
|---------|-------|-----|
| `isFallbackPublicClient` | `true` | MSAL.js is a public client (no client secret) |
| `enableIdTokenIssuance` | `true` | Some MSAL flows need ID tokens |
| SPA Redirect URIs | See below | Auth code flow with PKCE |

### SPA Redirect URIs to Register

```
https://<org>.crm.dynamics.com/WebResources/<prefix>_/auth_callback.html  ← Production
http://localhost:8181                                                      ← PCF test harness
https://<org>.crm.dynamics.com                                            ← Fallback
```

### Pre-Authorized Applications (Bypasses Consent)

If the same App Registration serves as both the API and the client (SPA), pre-authorize the app for its own scope:

```powershell
# Via Graph API
$body = @{
    api = @{
        preAuthorizedApplications = @(
            @{
                appId = "<client-id>"
                delegatedPermissionIds = @("<scope-id>")
            }
        )
    }
} | ConvertTo-Json -Depth 5

az rest --method PATCH `
    --url "https://graph.microsoft.com/v1.0/applications/<object-id>" `
    --body "@body.json" --headers "Content-Type=application/json"
```

This eliminates the admin consent requirement and allows `ssoSilent` to work without a consent prompt.

---

## Common Errors & Solutions

| MSAL Error Code | Cause | Solution |
|-----------------|-------|----------|
| `timed_out` | Popup redirect page loads D365 or doesn't have bridge script | Use web resource with redirect bridge |
| `popup_window_error` | Browser blocked the popup | User must allow popups for D365 domain |
| `consent_required` | No admin consent granted | Pre-authorize the app or grant admin consent |
| `interaction_required` | Token can't be obtained silently | Fall back to popup flow |
| `user_cancelled` | User closed the popup | Do nothing — don't show error |
| `interaction_in_progress` | Multiple concurrent sign-in attempts | Disable sign-in button during auth |

---

## Debugging Tips

1. **Always surface error codes** — never catch MSAL errors silently:
   ```typescript
   catch (e: any) {
       console.error(`MSAL [${e?.errorCode}]: ${e?.errorMessage}`);
   }
   ```

2. **Check localStorage** — look for keys starting with `msal.` to verify caching works

3. **Test ssoSilent separately** — if it works, you'll never need the popup:
   ```typescript
   const result = await msal.ssoSilent({ scopes, loginHint: "user@domain.com" });
   ```

4. **Verify redirect URI match** — the `redirectUri` in MSAL config must EXACTLY match a registered SPA redirect URI in Azure AD (including trailing slashes)

5. **Check `window.location.origin`** — in D365 PCF controls, verify this matches your registered redirect URI. PCF controls typically run in the main page context (same origin as D365).
