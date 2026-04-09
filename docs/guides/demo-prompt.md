# Demo Prompt

## How to Use This Prompt

1. Make sure you've completed setup first — see [prerequisites.md](prerequisites.md)
2. Start a new Copilot CLI session in the repo root: `copilot`
3. Copy everything below the line and paste it into the session
4. The AI will enter **plan mode** — let it read the spec, analyze the repo, and produce a plan
5. **Review the plan** before approving. This is the spec-driven workflow in action: plan first, execute second.
6. Once you approve the plan, the AI will execute each phase in sequence

> **Tip:** For the smoothest experience, use autopilot mode (`Shift+Tab`) after approving the plan. If running unattended, make sure all environment-specific values are in your `.github/instructions/demo-environment.instructions.md` file — otherwise the AI may skip steps that require user input.

---

Build, test, and deploy a PCF (PowerApps Component Framework) control for Dynamics 365 CE based on the spec in docs/spec/pcf-blob-requirements-summary.md.

## Phase 1 & 2: Build and Test Locally

Use the /pcf-control skill to:
1. Scaffold the BlobDocumentControl into the `src/` folder (namespace DucDemo, template field): `mkdir src`, `cd src`, then `pac pcf init`
3. Implement the control per the spec — lifecycle methods and CSS styling
4. Build with npm run build and fix any errors
5. Start the test harness and use Playwright to verify all test cases in the skill

If any test fails, fix the control code and re-run that test before continuing.

When all tests pass, commit: `git add -A && git commit -m "feat: implement BlobDocumentControl and verify locally"`

## Phase 3: Deploy to Power Platform

Use the /pac-deploy skill to:
6. Show me the authenticated pac CLI environments and ask me which one to use
7. Push the control with the publisher prefix and solution name from the demo environment instructions

When deployment succeeds, commit if any files changed: `git add -A && git commit -m "chore: deploy BlobDocumentControl to Power Platform"`

## Phase 4: Verify in Dynamics 365

Use the /d365-maker-portal skill to:
8. Open my D365 environment in the browser — if authentication is needed, pause and let me log in
9. If the PCF control is not yet on the Account form, add it to a text field using the form editor
10. Verify the control renders on the Account form

## Important Notes

- Reference the spec in docs/spec/pcf-blob-requirements-summary.md for all implementation details
- If something fails, diagnose and fix it before moving on — don't skip steps
