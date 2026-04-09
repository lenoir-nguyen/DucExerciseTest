# AI & Copilot Best Practices

Tips and principles for getting the most out of GitHub Copilot CLI — and AI-assisted development in general.

---

## Part 1: Working with GitHub Copilot CLI

### 1. Write Specs, Not Code

The single most effective thing you can do is write a clear spec before asking Copilot to implement anything. A spec:

- Eliminates ambiguity (the AI doesn't have to guess your intent)
- Is reusable across AI tools (works with Copilot CLI, Claude Code, Cursor, etc.)
- Serves as documentation after the AI finishes
- Is faster to write than the implementation code

Put specs in your repo so Copilot can reference them: *"Implement the control based on the spec in docs/spec/feature-name.md"*

### 2. Put Guidance in the Right Place

Copilot CLI has three layers for guidance: always-loaded repo instructions, scoped custom instructions, and on-demand agent skills. Choosing the right layer affects both output quality and context window efficiency. Keep always-loaded content lean, use scoped instructions for file-type conventions, and use skills for multi-step workflows.

For the full breakdown — including a decision table and examples from this repo — see [Copilot Customization Guide](copilot-customization.md).

### 3. Separate Specs, Instructions, Skills, and Prompts

There are four distinct layers of guidance, and each has a specific purpose: specs own implementation details, instructions provide repo-wide structure, skills teach generic platform workflows, and prompts orchestrate the session. When you blur these boundaries, you get bloated context, brittle skills, and incomplete specs.

For the detailed explanation of what belongs in each layer and why, see the [Copilot Customization Guide](copilot-customization.md).

### 4. Use Autopilot Mode for Multi-Step Tasks

Press `Shift+Tab` to cycle to Autopilot mode. In this mode, Copilot continues working until the task is complete — useful for:

- Scaffolding + implementing + building (one prompt, full workflow)
- Running tests and fixing failures iteratively
- Multi-file refactors

Use interactive mode when you want to review each step.

### 5. Leverage MCP Servers

MCP (Model Context Protocol) servers extend what Copilot can do:

- **Playwright MCP** — visual verification, browser automation, screenshot comparison
- **GitHub MCP** — work with issues, PRs, and branches from your terminal
- **Azure MCP** — manage Azure resources

Add them with `/mcp add` inside a Copilot CLI session.

### 6. Be Specific in Prompts

| Less Effective | More Effective |
|---------------|---------------|
| "Make a phone formatter" | "Implement the PhoneFormatterControl per the spec in docs/spec/phone-formatter-pcf.md" |
| "Deploy it" | "Push this PCF control to my environment using pac pcf push with publisher prefix dev" |
| "Test it" | "Use Playwright to type +442079460958 into the phone input and verify it displays as +44 20 7946 0958" |
| "Delete the PCF control" | "Use the /d365-maker-portal skill to remove the PhoneFormatterControl from the Business Phone field on the Contact Main form, save and publish, then remove it from the solution" |

### 7. Let It Read First

Point Copilot at existing code, docs, or specs before asking it to write:

- *"Read the spec in docs/spec/ and summarize the requirements"*
- *"Look at the existing control in src/ and explain how it handles formatting"*
- *"Use the /pac-deploy skill to push this control"*

### 8. Use It for D365/Power Platform Tasks Beyond PCF

Copilot CLI works well for many D365 development tasks:

- Writing plugins (C#) with proper pipeline context handling
- Generating Web API calls for Dataverse operations
- Creating solution deployment scripts
- Writing Power Automate custom connectors
- Generating TypeScript type definitions from Dataverse metadata

### 9. Manage Your Context Window

Every instruction file, skill, and conversation turn consumes tokens. Long sessions with many open files can fill your context window and degrade response quality.

**Keep context lean:**
- Use Agent Skills instead of always-loaded instruction files for long, situational guidance
- Use scoped `applyTo` patterns (`"**/*.ts"` not `"**/*"`) on instruction files

**Monitor and manage context inside a session:**
```
/context     ← see how much context is currently in use
/compact     ← summarize earlier conversation history to free up tokens
```

Use `/compact` when a session gets long — Copilot will summarize earlier decisions and free up space for the current task without losing important context.

### 10. Your Spec Is Your Contract

AI does exactly what you write — no more, no less. The quality of your spec determines the quality of your output more than anything else.

**What this means in practice:**
- If your spec doesn't specify which validation method to use, the AI picks one — and it might not be the one you want
- If your test data is unrealistic, the AI implements code that works for that test data, not for real production data
- Every edge case you don't mention is an edge case the AI might handle wrong

**Spec checklist before handing off to AI:**
- Does the spec specify the exact library methods to use?
- Are the test cases based on realistic data from your actual domain?
- Are the edge cases (empty, invalid, very long, special characters) explicitly covered?
- Does the spec define the testing strategy — what test cases to run, expected inputs and outputs, and what to verify?

The spec owns not just WHAT to build but HOW to verify it's correct. Keep test data and expected results in the spec (which is feature-specific), not in skills (which should remain generic and portable across features).

### 11. Teach AI to Ask, Not Assume

When AI fills in missing information by guessing, it often guesses wrong — and wrong defaults (publisher prefix, solution name, environment URL) can be hard to undo.

**Instead, encode ask-don't-assume in your skills.** In your `SKILL.md` description and body, explicitly tell the AI when to stop and ask:

```markdown
If the publisher prefix is not specified in the user's prompt, ask:
"What publisher prefix should I use? (e.g., `hsl`)"

If the solution name is not specified, ask:
"What solution should I add this control to?"
```

This pattern is especially valuable for:
- Deployment targets (wrong environment = real consequences)
- Publisher/solution names (affects ALM and downstream work)
- Any value that's hard to change after the fact

The AI will respect these instructions and prompt you instead of guessing — turning a potential mistake into a natural conversation.

**Autopilot mode caveat:** In autopilot mode, `ask_user` calls get auto-dismissed with "user not available — work autonomously." This means ask-based skills will fall back to guessing (or skipping) when running unattended. If your workflow uses autopilot, **supply all project-specific values in the prompt itself** so the AI never needs to ask. Keep skills generic (they teach HOW), and put the specifics (WHAT) in the prompt.

---

## Part 2: General AI Principles

Broader principles for working safely and effectively with any AI tool.

### 12. AI Is Only as Good as Your Prompt

Garbage in, garbage out. The model isn't psychic — it works with what you give it. A vague prompt gets a vague result. A specific, context-rich prompt with a clear goal gets a specific, usable result. This is the single biggest lever most people aren't pulling.

### 13. Context Window = Memory

Think of the context window as the AI's working memory — it can only see what's inside it. It degrades over a long session as old context gets pushed out. When you switch to a new task or topic, open a fresh context rather than continuing in the same window where it's already "thinking about" something else.

### 14. Planning Sessions Are Critical

Before asking AI to build anything non-trivial, spend a prompt or two on planning. Ask it to read the spec, summarize requirements, identify risks, and propose an approach. This surfaces misunderstandings early — before you've got 200 lines of wrong code to undo. Spec-driven prompting consistently outperforms ad-hoc requests.

### 15. "Allow All" — Use It Mindfully

Blanket auto-approval is convenient, but you're signing off on every tool call the AI makes without reviewing them. It's acceptable on routine dev tasks where you trust your prior prompts and the environment. **Strongly avoid it when the AI is browsing the internet** — websites can contain adversarial content designed to hijack AI tool calls (prompt injection). When in doubt, use interactive mode and review each step.

### 16. Use Codespaces or a Sandbox for Autonomous Tasks

When an AI agent has shell access and is running autonomously, it has a lot of power. Don't run that on your production machine with full credentials loaded. Use a Codespace, a dev container, or a dedicated sandbox environment so a runaway task can't touch anything critical. Treat it like you'd treat running untrusted code.

### 17. Never Put Secrets in Prompts

API keys, passwords, connection strings, tokens — none of these belong in a prompt. AI tools may log prompt content, send it to a cloud endpoint, or include it in training pipelines. Use environment variables, Key Vault, or `.env` files, and reference them in your code rather than pasting them into the chat.

### 18. Hallucinations Are Real — Always Verify Output

AI is confidently wrong sometimes. It may cite a function signature that doesn't exist, reference a package version that was never released, or generate logic that looks right but has a subtle bug. This is especially true for niche APIs and less-common frameworks. Review what it produces; don't merge without understanding it.

### 19. Protect Sensitive Data and PII

Before pasting code or data into an AI prompt, ask: does this contain customer records, PII, proprietary business logic, or anything under an NDA? Know your organization's data classification policy. When in doubt, anonymize or omit it. A query like "here's a customer record, help me debug this" can expose data you don't have the right to share with a third-party service.

### 20. You're Still Accountable for Every Line You Commit

Autopilot mode is powerful, but it doesn't transfer responsibility. Whatever goes into your source control is yours — you're on the hook for correctness, security, and licensing. Use it as a force multiplier, not an abdication. Review the diff before you push.

### 21. Validate Your Dependencies

AI will suggest packages to install. Those suggestions can be outdated (with known CVEs), overly complex for the task, or occasionally just wrong (hallucinated package names that don't exist on npm/PyPI). Check the package, verify the version, and run a security scan. Don't `npm install` something blindly because the AI recommended it.

### 22. Git Is Your Safety Net

When running autonomous or semi-autonomous tasks, commit frequently. If the AI goes off the rails on step 7 of 10, you want a clean checkpoint to roll back to — not a pile of entangled changes you have to unpick manually. Short-lived branches and small commits make AI-assisted development much easier to manage.

### 23. Apply Least Privilege to AI Tool Access

Don't give an AI agent more access than it needs for the current task. If it's writing a PCF control, it doesn't need credentials to your production environment. If it's generating docs, it doesn't need shell execution. Scope permissions to the task, and revoke or scope down when you're done.
