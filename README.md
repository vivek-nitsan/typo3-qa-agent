# TYPO3 QA Agent

Autonomous QA/QC testing and upgrade comparison for **TYPO3 v12, v13, and v14** — covering Content Elements, Plugins (FlexForms), any TCA Record Table (News, `tt_address`, custom `tx_*`), Backend Modules, Frontend verification, and optional PHP code quality (PHPStan, PHPUnit, Infection).

**Zero API dependency by default:** works seamlessly out of the box with deterministic rules, or driven directly by your coding agent (**Cursor IDE, Cursor Cloud Agents, Grok, Claude Code**) via the portable Agent Skill.

---

## Quick Start (5 Steps)

### 1. Install & Check Environment
```bash
npm install
npx qa-agent doctor --fix
```
*(Or run `bash skills/typo3-qa/scripts/setup.sh`.)*

### 2. Configure `.env`
Edit `.env` (created by `doctor --fix`, never commit it):
```dotenv
QA_BASE_URL=https://v14compo.ddev.site
QA_BE_USER=qa_bot
QA_BE_PASSWORD=your-qa-password
QA_TYPO3_CLI=ddev exec vendor/bin/typo3
```

### 3. (Optional, Recommended for Local DDEV) Install the Companion Extension
From your DDEV TYPO3 project root:
```bash
ddev composer config repositories.qa-agent '{"type": "path", "url": "/path/to/typo3-qa-agent/ns_qa_agent", "options": {"symlink": true}}'
ddev composer require nitsan/typo3-qa-agent:@dev
ddev exec vendor/bin/typo3 cache:flush
```
*(No extension? Leave `QA_TYPO3_CLI` empty — the agent automatically falls back to backend UI discovery and UI manifest cleanup.)*

### 4. Run Whole Testing (One Command)
```bash
npx qa-agent test --all
```
Runs **Content Elements, Plugins, TCA Record Tables, Backend Modules smoke checks, and Frontend checks**, generates a self-contained HTML report with embedded screenshots, and cleans up all QA records automatically.

### 5. Run Targeted Tests or Upgrade Comparisons
```bash
# Content elements & plugins only (record tables run ONLY when asked)
npx qa-agent test "test all content elements"
npx qa-agent test "test the news extension"

# TCA record tables (runs only when named or asked for)
npx qa-agent test "test news records"
npx qa-agent test "test tt_address"
npx qa-agent test "test table tx_myext_item"
npx qa-agent test "test all records"

# Compare ANY two TYPO3 versions (baseline is strictly read-only)
npx qa-agent compare https://v12compo.ddev.site https://v14compo.ddev.site
```

Pass `--keep` to skip cleanup and inspect the created QA page/records.

---

## Automatic QA Backend Users

`npx qa-agent doctor` and the start of every `npx qa-agent test` run check whether `QA_BE_USER` can log in. If the login fails, the host is allowlisted, and the companion extension CLI is configured, the runner offers to create a dedicated user. To create it non-interactively:

```bash
npx qa-agent doctor --create-user

# Optional non-admin editor for permission testing
npx qa-agent doctor --create-user --role editor
npx qa-agent test "test text element" --role editor
```

The runner generates a strong random password, sends it to the TYPO3 command through stdin, and saves `QA_BE_USER` / `QA_BE_PASSWORD` to `.env` (permissions 600), preserving other values. The editor uses `QA_EDITOR_USER` / `QA_EDITOR_PASSWORD`. If the current login works, nothing changes. An existing user's password is left unchanged unless you explicitly add `--reset-password`, which works only for users previously created by `qa:user`. If you are upgrading the companion extension and TYPO3 says `qa:user` is not defined, run `vendor/bin/typo3 cache:flush`.

Companion command (refused in `TYPO3_CONTEXT=Production`):

```bash
TYPO3_CONTEXT=Development vendor/bin/typo3 qa:user --username=qa_bot --role=admin --generate
TYPO3_CONTEXT=Development vendor/bin/typo3 qa:user --username=qa_editor --role=editor --generate --webmount=1
```

Use `--password-stdin` instead of `--generate` to supply a password through stdin. `--generate` prints the new password once; store it privately. Existing users are reported and left unchanged. The editor is assigned to the **QA Editors** group, which can edit pages, content elements and discovered record tables. By default its webmounts are the site root pages; use `--webmount` to restrict it to specific pages. The command grants the group access to those pages. Add file mounts to the group manually if the editor needs to use files.

Without a CLI (cloud agents or remote sites), create the user in the TYPO3 backend under **System > Backend Users**, set the matching credentials in `.env` or your cloud secrets, and run `npx qa-agent doctor` again.

## Add the Portable Skill to Any Project

The canonical Agent Skill lives in `skills/typo3-qa/` (following the open Agent Skills format, with `.cursor/skills/typo3-qa` already linked in this repo). To use it in another TYPO3 repo:

- **Cursor IDE / Cursor Cloud**: copy `skills/typo3-qa/` into `.cursor/skills/typo3-qa/`
- **Claude Code**: copy `skills/typo3-qa/` into `.claude/skills/typo3-qa/`
- **Generic Agent Skills hosts**: copy `skills/typo3-qa/` into `.agents/skills/typo3-qa/`

Your coding agent reads `SKILL.md`, runs `setup.sh`, inspects `discovery.json`, writes custom test plans/verdicts with **no external API key**, and runs `qa-agent`.

---

## Cloud Agents & Staging Environments (No DDEV, No Extension)

In cloud VMs (Cursor Cloud Agents, CI runners) where DDEV isn't present:
1. Point `QA_BASE_URL` at a reachable staging URL and add its host to `QA_ALLOWED_HOSTS`.
2. Leave `QA_TYPO3_CLI=` empty (or set it to an SSH command like `ssh user@staging "cd /var/www && vendor/bin/typo3"`).
3. Run `npx qa-agent test --all` — headless Chromium is the default, UI discovery reads CEs, plugins, record tables, and modules straight from the backend, and UI manifest cleanup deletes every record created during the run.

---

## Optional Code Quality Check (PHPStan, PHPUnit, Infection)

Runs **only when asked** — none of these tools are hard dependencies:
```bash
# Standalone extension check
npx qa-agent code packages/my_extension

# Include inside whole testing
npx qa-agent test --all --code packages/my_extension
```
- **PHPStan**: uses the extension's `phpstan.neon` if present, else level 5 on `Classes/`.
- **PHPUnit**: runs `Tests/` if present.
- **Infection** (mutation testing): runs automatically when PHPUnit passes and PCOV, Xdebug, or phpdbg is installed; reports MSI, Covered MSI, and top escaped mutants. Skips cleanly with an install hint if missing:
  ```bash
  composer require --dev phpstan/phpstan saschaegerer/phpstan-typo3 phpunit/phpunit infection/infection
  ```

---

### Accessibility (axe-core)
Visited frontend pages during `test` and `compare` are automatically audited with `@axe-core/playwright` and violations are grouped by impact (`critical`, `serious`, `moderate`, `minor`) in the HTML report. Non-blocking warnings by default; pass `--a11y-strict` to fail on critical/serious violations.

### Companion Skill (`lufox-digital/typo3-testing-skill`)
Use [lufox-digital/typo3-testing-skill](https://github.com/lufox-digital/typo3-testing-skill) to write and improve an extension's unit/functional tests, and this agent for autonomous QA of a running site. Install it as an optional companion with `npx qa-agent doctor --with-testing-skill` (or `bash skills/typo3-qa/scripts/setup.sh --with-testing-skill`). If an extension has `Build/Scripts/runTests.sh`, `qa-agent code` uses it automatically; pass `--bootstrap-tests` to invoke `setup-testing.sh`.

## Safety Guardrails
- **Host allowlist**: refuses writes unless host matches `QA_ALLOWED_HOSTS` (`localhost`, `127.0.0.1`, `*.ddev.site`, `*.local` by default).
- **Production refusal**: refuses writes whenever `TYPO3_CONTEXT=Production`.
- **Isolated & tagged**: every created page, sysfolder, CE, and record is tagged `[QA-AGENT <runId>]` and tracked in `qa-manifest.json`. Cleanup deletes only records from that run.

---

## Advanced

### Lower-Level Commands
- `npx qa-agent discover --out qa-reports/discovery.json`
- `npx qa-agent plan -d qa-reports/discovery.json -i "<instruction>" -o qa-reports/plan.json` (or `--from-file <plan.json>`)
- `npx qa-agent run -p qa-reports/plan.json --run-id <id>`
- `npx qa-agent report -i <results.json> -o <report.html>`
- `npx qa-agent cleanup --run-id <id> [--manifest <qa-manifest.json>] [--hard]`

### Optional Headless AI Providers (Off by Default)
By default `QA_AI_PROVIDER=rules` (zero API dependency). For headless CI runs where no host coding agent is present, you can optionally enable:
- **xAI Grok**: set `QA_AI_PROVIDER=grok`, `XAI_API_KEY=...`, `QA_AI_MODEL=grok-4.7` (OpenAI-compatible at `https://api.x.ai/v1`, or override `QA_AI_BASE_URL`).
- **Cursor CLI**: set `QA_AI_PROVIDER=cursor` (uses `cursor-agent -p ... --output-format json`).
- **Auto**: set `QA_AI_PROVIDER=auto` (Grok if key set → Cursor CLI if installed → Rules).

### Development & Unit Tests
```bash
npm run typecheck
npm test
```
