# GitHub Copilot Customization: Instructions, Skills, and When to Use Each

A practical guide for D365 developers using GitHub Copilot CLI.

---

## The Three Layers

Copilot CLI has three places you can put guidance. Understanding which to use has a real impact on session quality — especially as your sessions get longer.

### Layer 1: Repo Overview (`copilot-instructions.md`)

**Location:** `.github/copilot-instructions.md`
**Loaded:** Always, on every turn
**Purpose:** A brief (~10 line) description of what the repo is and how to work in it

This is the first thing Copilot reads when it starts in your repo. Keep it short — it's loaded on every single turn, so every line costs you token budget. Use it to orient the AI: what language, what framework, what key conventions to never violate.

**What belongs here:**
- What the repo is: "A PCF control for Dynamics 365 CE"
- Where to find things: paths to specs, guides, source code
- Structural rules: "All controls live under src/ — never scaffold in the repo root"

**What does NOT belong here:**
- Implementation conventions (library choices, data formats) — put these in the feature spec
- Step-by-step workflows — put these in skills
- CLI command references — put these in skills

---

### Layer 2: Custom Instructions (`.github/instructions/*.md`)

**Location:** `.github/instructions/your-topic.instructions.md`
**Loaded:** Automatically, scoped by `applyTo` glob pattern in YAML frontmatter
**Purpose:** Topic-specific conventions that are relevant whenever certain file types are in context

The `applyTo` pattern is the key lever. A file with `applyTo: "**/*.ts"` loads only when TypeScript files are being edited. A file with `applyTo: "**/*"` loads on every turn — use this sparingly.

**When to use instructions files:**
- Short coding conventions (5-30 lines) relevant to a specific file type
- Guardrails that should always be enforced ("always call notifyOutputChanged")
- Team naming conventions, file structure rules

**When NOT to use instructions files:**
- Long multi-step workflows (they'll load even when irrelevant)
- CLI command references with many subcommands
- Complex UI navigation steps

**Example (from this repo's original design — now converted to skills):**
```yaml
---
applyTo: "**/*.ts,**/*.xml,**/ControlManifest*"
---
# PCF Development patterns...
```

---

### Layer 3: Agent Skills (`.github/skills/<name>/SKILL.md`)

**Location:** `.github/skills/your-skill-name/SKILL.md`
**Loaded:** On demand — only when Copilot determines the skill is relevant, OR when explicitly invoked
**Purpose:** Detailed, step-by-step workflows for situation-specific tasks

This is the right tool when:
- The instructions would be too long to always load
- The guidance is only needed in specific phases of work
- You want the AI to follow a precise, multi-step process

**How to invoke explicitly:**
```
Use the /pcf-control skill to build the PhoneFormatterControl
```

Copilot also loads skills automatically when it judges them relevant based on the skill's `description` frontmatter field — this is why writing a clear description matters.

**Key design principle:** Skills should be **generic platform knowledge**, not feature-specific. A well-written skill teaches Copilot how to scaffold *any* PCF control, deploy *any* solution, or navigate the maker portal for *any* form — not just one specific control. Feature-specific details (which library to use, what test data to supply, what the expected output looks like) belong in the spec, not in the skill. This keeps skills reusable across features and keeps feature knowledge in a single authoritative place.

**SKILL.md format:**
```markdown
---
name: your-skill-name
description: >
  One to three sentences. When should Copilot use this skill?
  Be specific so Copilot can accurately match it to user requests.
---

# Your Skill Title

Detailed instructions here...
```

**Skill files must be named exactly `SKILL.md`.**

---

## Decision Table: Which to Use?

| Question | Answer | Use |
|----------|--------|-----|
| Is it relevant on every turn, always? | Yes, and it's short | `copilot-instructions.md` or instructions file |
| Is it relevant on every turn, always? | Yes, but it's long | Split: keep the short rule in instructions, move the detail to a skill |
| Is it only needed during specific phases? | Yes | Agent Skill |
| Is it a multi-step UI workflow (e.g., form editor)? | Yes | Agent Skill |
| Does it involve CLI commands specific to one phase? | Yes (e.g., deploy commands) | Agent Skill |
| Is it a coding convention for a specific file type? | Yes | Instructions file with scoped `applyTo` |
| Do you want it explicitly invokable by name? | Yes | Agent Skill |

---

## Context Window: Why This Matters

Every instruction and skill that loads consumes tokens from your context window. This has real consequences:

- **Shorter context = sharper responses.** Copilot performs better when the context contains only what's relevant to the current task.
- **Always-loaded instructions that aren't relevant are noise.** If the AI is writing TypeScript code and 2,000 tokens of D365 form editor navigation steps are loaded, those tokens are wasted.
- **Skills solve this.** The D365 form editor instructions are only loaded during Phase 4 deployment verification — not during Phase 1 when you're writing TypeScript.

### How to monitor context usage

Inside a Copilot CLI session, use:
```
/context
```
This shows how much of your context window is currently in use.

When context gets heavy (long sessions, many files open):
```
/compact
```
This summarizes earlier conversation history to free up context while preserving the key decisions made earlier in the session.

---

## The "Ask, Don't Assume" Pattern

One of the most useful things you can do in a skill is tell Copilot to ask the user for information rather than guessing.

**Without this pattern:**
The AI picks a publisher prefix, assumes a solution name, and you end up with ad-hoc setup that doesn't match your real environment.

**With this pattern (in your SKILL.md):**
```markdown
If the publisher prefix is not specified, ask the user:
"What publisher prefix should I use? (e.g., `hsl`)"

If the solution name is not specified, ask the user:
"What solution should I add this control to?"
```

This is especially important for:
- Environment-specific values (publisher prefix, solution name, environment URL)
- Decisions that affect the whole session (which branch to use, which entity to modify)
- Anything that would be hard to undo if guessed wrong

---

## This Repo's Architecture

This repo demonstrates the three-layer approach in practice.

### What we started with (Run 1)

All three instruction files used `applyTo: "**/*"` — loading everything on every turn:

```
.github/instructions/
  pcf-development.instructions.md    ← loaded always, even during deploy
  pac-cli.instructions.md            ← loaded always, even during implementation
  playwright-verification.instructions.md  ← loaded always
```

**What went wrong:**
- The pac CLI reference and Playwright steps were in context while the AI was writing TypeScript code — irrelevant noise
- There was no guidance for Phase 4 form editor navigation, so the AI improvised through the complex Power Apps UI without any playbook, causing multiple retries

### What we moved to (Run 2)

```
.github/instructions/
  demo-environment.instructions.md  ← short environment config, created by demo-setup on your demo branch (not in main/start)

.github/skills/
  demo-setup/SKILL.md         ← loaded only during environment setup
  pcf-control/SKILL.md        ← loaded only when building a PCF control
  pac-deploy/SKILL.md         ← loaded only during deployment
  d365-maker-portal/SKILL.md  ← loaded only when working with D365 via the browser
```

**Result:**
- `copilot-instructions.md` is purely structural — repo overview, key paths, folder conventions. No implementation details.
- Skills are generic platform playbooks — they teach *how* to scaffold, deploy, and navigate D365 without referencing any specific control or feature
- Implementation details (library choices, data formats, test cases, expected outputs) live in the feature spec under `docs/spec/`, which the AI reads before planning
- The prompt orchestrates everything: it tells the AI which spec to read, which skills to use, and provides session-specific values (publisher prefix, solution name, environment URL)
- Skills include ask-don't-assume patterns for values the prompt doesn't supply
- The form editor skill gives Copilot a step-by-step Playwright playbook for the complex Power Apps UI

---

## A Teachable Moment: When AI Does Exactly What You Said

During Run 1, the initial test case was `5551234567` — a US number that looks perfectly valid. But `libphonenumber-js`'s `isValidPhoneNumber()` returns `false` for it because 555 is a reserved area code in the NANP (North American Numbering Plan). The AI faithfully implemented `isValidPhoneNumber()`, the test failed, and a fix commit was needed.

**The lesson:** AI does exactly what your spec says. It doesn't know that your test data is unrealistic. The fix was to use real test data (`2123456789`, a valid NY number) — not to make the code more permissive.

This is a general principle: **your spec is your contract.** The AI will implement it faithfully. Edge cases, test data choices, and implementation method choices all flow from what you write in the spec, not from what you intended.

---

## User-Level Personal Skills

You can also create personal skills that work across all your projects:

**Location:** `~/.copilot/skills/<name>/SKILL.md`

These are useful for:
- Personal workflow patterns you use across many repos
- Team-specific tools that every project uses (e.g., ADO integration steps)
- Debugging patterns you apply everywhere

They work exactly like repo skills, but are available in every Copilot CLI session regardless of which repo you're in.
