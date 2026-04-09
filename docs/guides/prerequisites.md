# Prerequisites

## Getting Ready for the Demo

The fastest path is Steps 1-3 below — the **demo-setup skill automates** prerequisite verification, pac CLI auth, branch creation, and environment config. The [Manual Setup Reference](#manual-setup-reference) section at the bottom is there if you need to install or configure something by hand.

### Step 1: Install the required tools

- [PowerShell](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell-on-windows) (v6 / PowerShell Core or later) — **Windows only; required by the Copilot CLI**
- [Node.js LTS](https://nodejs.org) (v20.x or later)
- [Git](https://git-scm.com)
- [.NET SDK](https://dotnet.microsoft.com/download) (6.0 or later)
- [Power Platform CLI](https://learn.microsoft.com/en-us/power-platform/developer/cli/introduction) — `dotnet tool install --global Microsoft.PowerApps.CLI.Tool`
- [GitHub Copilot CLI](https://github.com/features/copilot/cli) — requires a GitHub Copilot subscription

### Step 2: Clone the repository

```bash
git clone https://github.com/hitachisolutionsamerica/devtech-ai-demo
cd devtech-ai-demo
git checkout start
```

### Step 3: Run demo-setup in a Copilot CLI session

Open a Copilot CLI session in the repo and run the demo-setup skill:

```bash
copilot
```

Then prompt:

```
Use the /demo-setup skill to verify my environment and get me ready for the demo.
```

The skill will check prerequisites, authenticate the pac CLI, create your demo branch, generate the environment config, and log into the maker portal. When everything is green, exit the session.

### Step 4: Start a new session for the demo

```bash
copilot
```

Open [docs/guides/demo-prompt.md](demo-prompt.md) and paste the prompt. Your environment is ready — the demo starts at Phase 1.

---

## Manual Setup Reference

Use this section if you need to configure anything by hand, or if the demo-setup skill flags a specific tool as missing.

### PowerShell Core (Windows only)

The Copilot CLI requires PowerShell v6 or higher on Windows. Windows PowerShell 5.1 (the built-in version) is **not** supported.

```bash
winget install Microsoft.PowerShell
```

Or download from [aka.ms/powershell](https://aka.ms/powershell). After installation, launch `pwsh` to confirm it works. Verify:

```bash
pwsh --version   # Should be 7.x or later
```

> **VS Code PATH issue:** If `pwsh` isn't recognized inside VS Code terminals even after installation, VS Code needs to be fully closed and reopened — opening a new terminal tab is not enough. If it still fails, use Windows Terminal to launch the Copilot CLI instead.

### Node.js (LTS)

Download and install from [nodejs.org](https://nodejs.org). Verify:

```bash
node --version   # Should be v20.x or later
npm --version    # Should be v10.x or later
```

### Git

Download from [git-scm.com](https://git-scm.com). Verify:

```bash
git --version
```

### .NET SDK

Required for installing the Power Platform CLI. Download from [dotnet.microsoft.com](https://dotnet.microsoft.com/download). Verify:

```bash
dotnet --version   # Should be 6.0 or later
```

### Power Platform CLI (pac)

Install via the .NET tool:

```bash
dotnet tool install --global Microsoft.PowerApps.CLI.Tool
```

Or download from [Microsoft Learn](https://learn.microsoft.com/en-us/power-platform/developer/cli/introduction). Verify:

```bash
pac --version
```

### GitHub Copilot CLI

Requires a GitHub Copilot subscription (Free, Pro, Pro+, Business, or Enterprise).

```bash
# Linux / macOS
curl -fsSL https://gh.io/copilot-install | bash

# Windows
winget install GitHub.Copilot

# Cross-platform (npm)
npm install -g @github/copilot
```

Verify:

```bash
copilot --version
```

### Power Platform Developer Environment

You need a Power Platform Developer Environment. If you don't have one:

1. Go to [Power Platform Admin Center](https://admin.powerplatform.microsoft.com)
2. Select **Environments** > **+ New**
3. Choose **Developer** as the environment type
4. Wait for provisioning to complete

### Authenticate pac CLI

```bash
pac auth create --environment https://YOUR-ORG.crm.dynamics.com
```

Replace `YOUR-ORG` with your environment's org name.

### Configure Playwright MCP Server

Copilot CLI needs the Playwright MCP server for visual verification. Add it inside a Copilot CLI session:

```
/mcp add playwright npx @playwright/mcp@latest
```

Or manually edit `~/.copilot/mcp-config.json`:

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
