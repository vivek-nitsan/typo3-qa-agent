# QA Agent JSON Schemas (for Host Coding Agents)

When acting as the AI planner inside Cursor, Grok, Claude Code, or a cloud coding agent:

Before writing a plan, follow the **Availability on the QA page** rules in [plan-schema.md](plan-schema.md#availability-on-the-qa-page).

## TestPlan JSON (`qa-agent plan --from-file <plan.json>` or `qa-agent test --plan <plan.json>`)
```json
{
  "schemaVersion": "1.1",
  "generatedAt": "2026-12-31T00:00:00.000Z",
  "instruction": "Test text CE and tx_news_domain_model_news records",
  "wholeTesting": false,
  "aiProvider": "Host Agent",
  "typo3Version": "14.3.14",
  "majorVersion": 14,
  "rootPageId": 1,
  "testCases": [
    {
      "id": "tc-001",
      "name": "Text CE — Lifecycle",
      "category": "lifecycle",
      "targetType": "content_element",
      "ctype": "text",
      "wizardGroup": "default",
      "description": "Create, verify on frontend, edit, hide/unhide.",
      "fields": { "header": "QA Text Heading", "bodytext": "QA body text" },
      "actions": ["create", "verify_frontend", "edit", "hide_unhide"],
      "expectSaveSuccess": true,
      "expectedFrontendText": ["QA Text Heading"]
    },
    {
      "id": "tc-002",
      "name": "News Record — Create, Edit & Verify",
      "category": "record",
      "targetType": "record",
      "ctype": "",
      "table": "tx_news_domain_model_news",
      "labelField": "title",
      "hiddenField": "hidden",
      "description": "Create News record in QA folder, verify save, edit title, toggle hidden.",
      "fields": { "title": "QA News Article", "teaser": "QA Teaser" },
      "actions": ["create", "edit", "hide_unhide"],
      "expectSaveSuccess": true,
      "expectedFrontendText": []
    }
  ]
}
```

## CompareVerdict JSON (`qa-agent compare <base> <cand> --verdict-from-file <verdict.json>`)
```json
{
  "verdict": "matches" | "matches with minor differences" | "regressions found",
  "parityScore": 98,
  "summary": "Candidate matches baseline across crawled pages.",
  "fixList": [
    {
      "priority": "P2",
      "area": "CType:list",
      "classification": "expected",
      "description": "Legacy list CType removed in TYPO3 v14.",
      "likelyCause": "TYPO3 13->14 list_type to CType migration",
      "suggestedFix": "Ensure all plugins register as CType."
    }
  ]
}
```
