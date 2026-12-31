---
name: typo3-qa
description: Test a TYPO3 site from any user instruction. The agent discovers the site, writes a test plan, runs it, explains the results, and cleans up. Also compares TYPO3 versions and checks extension code. Works in Cursor, Cursor Cloud, Grok and Claude Code without API keys.
---

# TYPO3 QA Agent Skill

You are the tester. Read the user's instruction, decide what to test, and write the plan yourself.
The built-in rules planner is only a fallback for command-line use without an agent.
Never print passwords.

## Step 1: Set up
1. If needed, run `npm install` and `npx qa-agent doctor --fix`.
2. For local DDEV, install the companion extension once: `npx qa-agent install-extension <projectDir>`.
3. Check `.env`:
   - `QA_BASE_URL`: the site URL. Ask the user if missing.
   - `QA_TYPO3_CLI`: `ddev exec vendor/bin/typo3` for DDEV. Empty for cloud or remote sites.
   - `QA_PROJECT_DIR`: the TYPO3 project folder, if qa-agent is outside it.
4. Run `npx qa-agent doctor`.
5. If the login fails, tell the user you will create a QA backend user, then run `npx qa-agent doctor --create-user`.
   - DDEV "could not find a project": set `QA_PROJECT_DIR`.
   - A `qa:` command "is not defined": flush the TYPO3 cache.
   - No CLI: ask the user to create the user in **System > Backend Users**.
6. If the instruction is about editor permissions, also run `npx qa-agent doctor --create-user --role editor`.

## Step 2: Understand the instruction
Read what the user asked. It can be anything: a content element, a record, a module, a permission, a frontend page, an editor feature.

## Step 3: Discover
```bash
npx qa-agent discover --out qa-reports/discovery.json
```
Read `discovery.json` to see the content elements, plugins, record tables and modules that exist. Pass `--pid <uid>` to check availability under a specific QA parent page. Only plan items available there; see `references/plan-schema.md`.

## Step 4: Write the plan
Write `qa-reports/plan.json` yourself. Follow `references/plan-schema.md`. See `references/examples.md` for examples.
- Use built-in case types when they fit: `content_element`, `plugin`, `record`, `module`.
- Use `targetType: "steps"` for everything else.
- Only test what the user asked for. For "test everything", cover content elements, plugins, records and modules, and keep the plan reasonable in size.

Other requests:
- Compare two versions: `npx qa-agent compare <baselineUrl> <candidateUrl>`. The baseline is only read.
- Code quality (only when asked): `npx qa-agent code packages/<ext>`.

## Step 5: Run
```bash
npx qa-agent run --plan qa-reports/plan.json
```
If the plan is rejected, read the error, fix the plan, and run it again.

## Step 6: Report
Read `results.json` in the run folder. Tell the user in plain language:
- how many checks passed and failed,
- what failed and why,
- items that are not available on this page,
- the path to `report.html`.

## Step 7: Clean up
Run the cleanup command printed by `run`:
```bash
npx qa-agent cleanup --run-id <runId> --manifest <qa-manifest.json>
```
Skip cleanup only if the user wants to inspect the test data.

## Safety
- Never write to production hosts or when `TYPO3_CONTEXT=Production`.
- Use `--reset-password` only if the user agrees.
