---
name: typo3-qa
description: Autonomous TYPO3 Backend QA/QC Agent, TCA Record Tester, Upgrade Comparison, and optional PHP Code Quality Skill. Works with zero API keys in Cursor IDE, Cursor Cloud Agents, Grok, Claude Code, or any Agent Skills host.
---

# TYPO3 QA Agent Skill

You (the host coding agent) are the AI brain — **no external API key is needed**. Drive `npx qa-agent` directly, or write custom test plans/verdicts using `references/schemas.md`.

## Step 1: Detect Environment & Setup
Run `bash skills/typo3-qa/scripts/setup.sh` (or `npx qa-agent doctor --fix`) if `node_modules` or Playwright Chromium isn't installed yet.
- Check `.env` for `QA_BASE_URL`, `QA_BE_USER`, `QA_BE_PASSWORD`, and `QA_TYPO3_CLI`.
- If running in a **cloud agent** (no DDEV, no local TYPO3 CLI), leave `QA_TYPO3_CLI` empty — the runner automatically uses backend UI discovery and UI manifest cleanup.
- Ask the user for the URL if `.env` is missing it. Never paste passwords into reports or chat.
- Run `npx qa-agent doctor` to check the backend login. The start of `npx qa-agent test` also checks it.
- If the login fails and the TYPO3 companion CLI is available on an approved, non-production host, **tell the user** that you are creating a QA backend user, then run `npx qa-agent doctor --create-user`. It generates a random password, passes it through stdin, and saves it to `.env`. Do not read out or print the saved credentials.
- For editor permission testing, use `npx qa-agent doctor --create-user --role editor` (saves `QA_EDITOR_USER` and `QA_EDITOR_PASSWORD`), then `npx qa-agent test "test text element" --role editor`.
- Do not use `--reset-password` unless the user explicitly agrees to reset an existing QA user's password.
- Without a CLI (cloud or remote), ask the user to create the backend user under **System > Backend Users** and store the credentials in `.env` or cloud secrets, then rerun `npx qa-agent doctor`.

## Step 2: Choose Mode from User's Request
1. **Whole Testing** (*"do whole testing"*, *"test everything"*):
   ```bash
   npx qa-agent test --all
   ```
   Tests CEs, plugins, all record tables (News, `tt_address`, custom `tx_*`), backend module smoke checks, and frontend checks in one combined report, then cleans up.
   *(Add `--code packages/<ext>` ONLY if the user also asks for code quality checks.)*
2. **Targeted QA Run**:
   - Content elements & plugins only (default — does **not** touch record tables unless asked):
     ```bash
     npx qa-agent test "test all content elements"
     npx qa-agent test "test the news extension"
     ```
   - Specific TCA record tables (runs **only when asked**):
     ```bash
     npx qa-agent test "test news records"
     npx qa-agent test "test tt_address"
     npx qa-agent test "test table tx_myext_item"
     npx qa-agent test "test all records"
     ```
   - **Custom Host-Agent Plan** (when the user gives nuanced instructions): run `npx qa-agent discover --out qa-reports/discovery.json`, read it, write `qa-reports/plan.json` following `references/schemas.md`, then run `npx qa-agent test --plan qa-reports/plan.json`.
3. **Upgrade / Version Comparison** (*"compare v12 vs v14"*, *"check if v14 works like v13"*):
   ```bash
   npx qa-agent compare <baselineUrl> <candidateUrl>
   ```
   Baseline is strictly read-only. You can inspect `compare-results.json`, write a `verdict.json` per `references/schemas.md`, and pass `--verdict-from-file verdict.json` if you want to supply your own AI verdict.
4. **Optional Code Quality Check** (*"check code of ns_xyz"* — runs ONLY when asked):
   ```bash
   npx qa-agent code packages/ns_xyz
   ```
   Runs `Build/Scripts/runTests.sh` (`-s phpstan`, `-s unit`, `-s mutation`) if present, else direct `vendor/bin/` PHPStan, PHPUnit, and Infection. If the user wants tests created or the code check found none, install/use the companion `typo3-testing` skill (`setup-testing.sh` / `generate-test.sh` — install via `npx qa-agent doctor --with-testing-skill`), ask the user before writing into their extension, then rerun `qa-agent code`.
   - Accessibility (`@axe-core/playwright`) runs automatically on visited frontend pages (non-blocking warnings by default; pass `--a11y-strict` to fail on serious/critical violations).

## Step 3: Report & Safety
- Read the generated `results.json` (or `compare-results.json`), summarize passed/failed counts, key issues, and give the user the path to `report.html`.
- Never run writes against Production hosts or `TYPO3_CONTEXT=Production`.
- Cleanup runs automatically at the end of `qa-agent test` (unless `--keep` was passed).
