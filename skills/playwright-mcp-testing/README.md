# Playwright MCP — Browser Automation for Testing & D365 Interaction

A reference guide for using Playwright MCP (Model Context Protocol) to automate browser testing of PCF controls locally and interact with Dynamics 365 / Power Apps through the browser.

---

## What Is Playwright MCP?

Playwright MCP is a browser automation server that exposes Playwright's capabilities as MCP tools. It launches a persistent Chrome instance (profile: `mcp-chrome`) and provides tools like `browser_navigate`, `browser_click`, `browser_type`, and `browser_snapshot` that an AI agent can call to interact with web pages programmatically.

**Key use cases:**
- Test PCF controls in the local test harness (`localhost:8181`)
- Navigate the Power Apps Maker Portal to add/remove controls from forms
- Verify PCF controls render correctly on live D365 records
- Debug rendering or authentication issues in the browser

---

## Installation & Setup

### Step 1: Install via Copilot CLI

Inside a Copilot CLI session:
```
/mcp add playwright npx @playwright/mcp@latest
```

This adds the Playwright MCP server to your user-level config.

### Step 2: Verify Configuration

The config is stored at `~/.copilot/mcp-config.json`. Check it exists:
```powershell
Get-Content "$env:USERPROFILE\.copilot\mcp-config.json" 2>$null | Select-String "playwright"
```

Expected config structure:
```json
{
  "mcpServers": {
    "playwright": {
      "type": "local",
      "command": "npx",
      "args": ["@playwright/mcp@latest"],
      "tools": ["*"]
    }
  }
}
```

### Step 3: Live Smoke Test (Required)

Config existence alone is NOT enough. Run a live test:
```
browser_navigate to about:blank
```

- ✅ **Success:** Tool responds normally — Playwright is working
- ❌ **Failure:** See Troubleshooting section below

### Step 4: If Smoke Test Fails

```bash
# Test the MCP server outside Copilot CLI
npx @playwright/mcp@latest

# If that fails, install browser binaries
npx playwright install

# Then restart the Copilot CLI session
```

---

## Available Browser Tools

| Tool | Purpose | Example |
|------|---------|---------|
| `browser_navigate` | Navigate to a URL (must be called first) | `browser_navigate("http://localhost:8181")` |
| `browser_snapshot` | Capture current page state (screenshot) | Verify page loaded, check element visibility |
| `browser_click` | Click an element on the page | Click buttons, links, form fields |
| `browser_type` | Type text into a focused input | Enter test data into fields |
| `browser_wait_for` | Wait for text or element to appear | Wait for async content to load |

> **Rule:** You MUST call `browser_navigate` before any other tool. There is no page to act on until you navigate.

---

## Use Case 1: PCF Control Local Testing

### Workflow

1. **Build the control:**
   ```powershell
   cd <control-source-directory>
   npm run build
   ```

2. **Start the dev server (async — must stay attached):**
   ```powershell
   # Run with mode: "async" — NOT detach: true
   npm start
   ```
   Wait for: `[Browsersync] Watching files...` — this signals the server is ready.

3. **Navigate to test harness:**
   ```
   browser_navigate to http://localhost:8181
   ```

4. **Take initial snapshot:**
   ```
   browser_snapshot
   ```
   Verify the control renders (toolbar, grid/cards, empty state, etc.)

5. **Test interactions:**
   - Click the field area
   - Type test input via `browser_type`
   - Tab out or click elsewhere
   - Take snapshot to verify output
   - Check the **Outputs** panel in the test harness for stored values

6. **Test responsive layout:**
   - Resize the browser window
   - Verify mobile layout toggles at ≤ 480px breakpoint

### Test Harness Details

| Setting | Value |
|---------|-------|
| URL | `http://localhost:8181` |
| Dev Server | BrowserSync (auto-reloads on file changes) |
| Ready Signal | `[Browsersync] Watching files...` |
| Outputs Panel | Shows the value the control would store in CRM |

---

## Use Case 2: Power Apps Maker Portal

### Authentication

Navigate to `https://make.powerapps.com`. If prompted to sign in, **pause and let the user log in manually**. The AI agent cannot complete MFA prompts.

### Navigation Patterns

**Always prefer sidebar navigation over URL construction:**
- Click **Tables** in the left sidebar → tables list
- Click **Solutions** in the left sidebar → solutions list

### Critical: Clicking Items in Data Grids

Power Apps Fluent UI renders **all links in data grids** with `aria-disabled="true"`. This is a UI framework pattern — the items are NOT actually disabled. Playwright will refuse to click and timeout.

**Correct approach:**
1. Click the **ROW** (not the link text) — this selects the row
2. A command bar appears with "Open", "Edit", etc.
3. Click **"Open"** to navigate

**Wrong approaches (will fail):**
- Clicking the link text directly → Playwright times out
- JavaScript `.click()` on the link → fires but won't navigate
- `{ force: true }` click → may click but won't navigate

### Adding a PCF Control to a Form

1. Navigate to `https://make.powerapps.com`
2. Click **Tables** → find target table (row-click → "Open")
3. Click **Forms** under "Data experiences"
4. Find the **Main** form → **Edit**
5. Wait for form editor canvas to load (take snapshot to confirm)
6. Click the target field on the form
7. In right panel → **Components** → **+ Get more components**
8. Select your control from the **Code** tab
9. Configure property bindings → **Done**
10. **Save** (Ctrl+S) — wait for confirmation
11. **Publish** — wait for "Published successfully" banner

> ⚠️ **Save ≠ Publish.** Saving without publishing does NOT make changes visible on the live form.

### Verifying on a Live Record

Navigate to a record:
```
https://<org>.crm.dynamics.com/main.aspx?etn=account&pagetype=entityrecord
```

**Checklist:**
- Does the field show the PCF control (not default text input)?
- Hard-refresh (`Ctrl+Shift+R`) to bypass cache
- Check browser console for JavaScript errors
- Verify stored value: `Xrm.Page.getAttribute("<field_name>").getValue()`

---

## Use Case 3: Debugging in D365

### Common Issues

| Symptom | Likely Cause | Fix |
|---------|-------------|-----|
| Control doesn't render | Form not published, or cached | Hard-refresh (`Ctrl+Shift+R`), verify Publish completed |
| Control shows old version | PCF bundle cached | Clear cache or hard-refresh |
| "Control not found" in picker | Not pushed to environment | Run `pac pcf push` first |
| Control renders but doesn't work | Property bindings incorrect | Check form editor → field → Components panel |
| Auth popup fails | MSAL redirect URI mismatch | Verify App Registration redirect URIs |

### Limitations of Browser Automation in D365

| Barrier | Impact |
|---------|--------|
| **D365 login / MFA** | Agent must pause for user to complete sign-in |
| **MSAL popup auth** | Cross-window popup flows can't be automated with MFA |
| **Nested iframes** | Form editor and model-driven apps use deep iframe nesting — snapshots may be incomplete |
| **Async loading** | Component picker, form saves, and publish all load asynchronously |
| **Aggressive caching** | Even after deploy + publish, cached bundles may serve old code |

---

## Self-Healing: Chrome Profile Conflicts

### Problem

If a previous Playwright session crashed or wasn't closed cleanly, Chrome may still be running with the `mcp-chrome` profile. Playwright cannot launch a second instance with the same profile.

**Symptoms:**
- `"Opening in existing browser session"`
- `"Failed to launch the browser process"`

### Fix

Run this **before** retrying any browser tool:
```powershell
Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
  Where-Object { $_.CommandLine -like '*mcp-chrome*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

Then retry `browser_navigate`. If it still fails, ask the user to close Chrome manually.

---

## Iframe & Async Gotchas

### Iframes

The Power Apps form editor and D365 model-driven apps render inside **nested iframes**. Playwright snapshots may not fully penetrate them.

**Workaround:** Wait longer for the page to fully load before taking snapshots. Use `browser_wait_for` with text that appears after load (e.g., a known field label).

### Async Loading

- **Component picker:** Loads its list asynchronously — wait for it to populate before searching
- **Form save:** Takes 3-5 seconds — wait for save confirmation before proceeding
- **Publish:** Wait for the "Published successfully" banner before navigating away

### Unsaved Changes Dialog

The form editor shows a confirmation dialog if you navigate away with unsaved changes. Always **Save** before navigating. If the dialog appears unexpectedly, take a snapshot to understand the state.

---

## Troubleshooting Matrix

| Problem | Cause | Solution |
|---------|-------|----------|
| Browser tools unavailable | MCP not configured | Run `/mcp add playwright npx @playwright/mcp@latest` in Copilot CLI |
| `browser_navigate` fails | Browser binaries not installed | Run `npx playwright install` |
| Chrome won't launch | `mcp-chrome` profile already in use | Run self-healing PowerShell command (see above) |
| Snapshot shows blank page | Page not loaded yet | Add wait time, use `browser_wait_for` |
| Click on data grid link fails | `aria-disabled="true"` Fluent UI pattern | Click row first, then use command bar "Open" |
| Form editor canvas empty | Nested iframes not rendered | Wait longer, take another snapshot |
| Control not visible after publish | Browser cache | Hard-refresh: `Ctrl+Shift+R` |

---

## Key Configuration Values

| Item | Value | Notes |
|------|-------|-------|
| NPX Package | `@playwright/mcp@latest` | Auto-resolves to latest version |
| Chrome Profile | `mcp-chrome` | Persistent across sessions |
| MCP Config File | `~/.copilot/mcp-config.json` | User home directory |
| Test Harness URL | `http://localhost:8181` | BrowserSync dev server |
| Maker Portal URL | `https://make.powerapps.com` | Power Apps admin UI |
| MCP Server Type | `local` | Runs npx command directly |
| Dev Server Ready Signal | `[Browsersync] Watching files...` | Confirms test harness is up |

---

## Quick Reference: New Machine Setup

Run these steps on any new machine to get Playwright MCP working:

```bash
# 1. Ensure Node.js is installed
node --version  # Should be v18+

# 2. Inside a Copilot CLI session
/mcp add playwright npx @playwright/mcp@latest

# 3. Install browser binaries (if needed)
npx playwright install

# 4. Smoke test
# Call browser_navigate to about:blank — should succeed

# 5. If Chrome profile conflict
# Run self-healing PowerShell command from the Self-Healing section
```

After this, all browser automation tools (`browser_navigate`, `browser_click`, `browser_snapshot`, `browser_type`, `browser_wait_for`) are available in Copilot CLI sessions.
