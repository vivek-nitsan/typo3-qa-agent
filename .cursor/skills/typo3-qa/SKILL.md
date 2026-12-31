---
name: typo3-qa
description: Autonomous TYPO3 Backend QA/QC Agent and Upgrade Comparison Skill. Use when asked to QA test TYPO3 content elements, plugins, extensions, or compare any two TYPO3 versions (e.g. v12 vs v14, v13 vs v14, or before/after an extension update).
---

# TYPO3 Backend QA/QC Agent Skill

Drive the `qa-agent` CLI directly from Cursor IDE with **zero external API keys required** (Cursor acts as the AI planner and diff classifier), OR let `qa-agent` call **xAI Grok** (`XAI_API_KEY`, default model `grok-4.7`) or **Cursor CLI** (`cursor-agent`) headlessly.

## Safety Rules (Always Enforce)
1. Never run write tests against Production hosts or when `TYPO3_CONTEXT=Production`.
2. Keep credentials in `.env` only (`QA_BE_USER`, `QA_BE_PASSWORD`). Never paste passwords into chat or reports.
3. Always run `cleanup --run-id <runId>` after a QA run so no `[QA-AGENT <runId>]` records remain.
4. For `compare`, the baseline URL is strictly read-only.

## Mode 1: QA Test Run (Inside Cursor IDE — No API Key Needed)

When the user says something like *"Test all content elements"*, *"Test the News extension"*, or *"Verify all custom content elements"*:

1. **Discover** the target TYPO3 project:
   ```bash
   npx qa-agent discover --out qa-reports/discovery.json
   ```
2. **Read** `qa-reports/discovery.json` and **write** `qa-reports/plan.json` yourself following the `TestPlan` JSON schema:
   ```json
   {
     "schemaVersion": "1.0",
     "generatedAt": "2026-12-31T00:00:00.000Z",
     "instruction": "<user instruction>",
     "aiProvider": "Cursor IDE",
     "typo3Version": "<from discovery>",
     "majorVersion": 14,
     "rootPageId": 1,
     "testCases": [
       {
         "id": "tc-001",
         "name": "Text CE — Full Lifecycle",
         "category": "lifecycle",
         "targetType": "content_element",
         "ctype": "text",
         "listType": null,
         "wizardGroup": "default",
         "description": "Create, verify on frontend, edit, hide/unhide.",
         "fields": { "header": "QA Text Heading", "bodytext": "QA body text" },
         "flexFormFields": {},
         "actions": ["create", "verify_frontend", "edit", "hide_unhide"],
         "expectSaveSuccess": true,
         "expectedFrontendText": ["QA Text Heading"]
       }
     ]
   }
   ```
   Validate your plan with:
   ```bash
   npx qa-agent plan --from-file qa-reports/plan.json --out qa-reports/plan.validated.json
   ```
   *(Or let Grok / Cursor CLI / Rules generate the plan automatically: `npx qa-agent plan -d qa-reports/discovery.json -i "<instruction>" -o qa-reports/plan.validated.json`)*
3. **Run** Playwright tests in the real TYPO3 backend & frontend:
   ```bash
   npx qa-agent run --plan qa-reports/plan.validated.json --discover qa-reports/discovery.json --run-id <runId>
   ```
   This automatically generates `qa-reports/qa-<runId>/results.json` and the self-contained `qa-reports/qa-<runId>/report.html`.
4. **Clean up** tagged QA records:
   ```bash
   npx qa-agent cleanup --run-id <runId> --hard
   ```
5. **Summarize** passed/failed counts, issues, and the path to `report.html` for the user.

## Mode 2: Upgrade / Version Comparison (Any Two TYPO3 Versions)

When the user says *"Compare v12 vs v14"*, *"Compare staging against production baseline"*, or *"Check if v14 works like v13"*:

1. Optionally run `discover` on both baseline and candidate into `qa-reports/base-discovery.json` and `qa-reports/cand-discovery.json`.
2. Run `compare` (baseline is read-only):
   ```bash
   npx qa-agent compare \
     --baseline <baseline-url> \
     --candidate <candidate-url> \
     --baseline-discover qa-reports/base-discovery.json \
     --candidate-discover qa-reports/cand-discovery.json \
     --run-id <runId>
   ```
3. **Optional Cursor IDE Verdict Override**: Read `qa-reports/compare-<runId>/compare-results.json`, analyze the page diffs, pixel ratios, console errors, and inventory diff yourself, write a `CompareVerdict` JSON file (`verdict`, `parityScore`, `summary`, `fixList`), and re-run with `--verdict-from-file qa-reports/verdict.json` (or regenerate HTML with `npx qa-agent report`).

## Headless AI Provider Selection
- `QA_AI_PROVIDER=grok` with `XAI_API_KEY` (default model `grok-4.7`)
- `QA_AI_PROVIDER=cursor` (invokes headless `cursor-agent -p ... --output-format json`)
- `QA_AI_PROVIDER=rules` (deterministic rule-based planner & classifier)
- `QA_AI_PROVIDER=auto` (default): Grok if `XAI_API_KEY` is set -> Cursor CLI if installed -> Rules.
