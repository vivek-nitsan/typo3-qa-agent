# Plan format (plan.json)

The host agent writes `qa-reports/plan.json`. Then run:

```bash
npx qa-agent run --plan qa-reports/plan.json
```

## Basic shape

```json
{
  "instruction": "what the user asked",
  "testCases": [ ... ]
}
```

Only `testCases` is required. Each test case has an `id`, a `name`, and a `targetType`.

## Built-in case types

Use these when they fit. The runner does the clicks for you.

| targetType | Use for | Main fields |
|---|---|---|
| `content_element` | Create a content element and check the frontend | `ctype`, `fields`, `expectedFrontendText` |
| `plugin` | Create a plugin | `ctype`, `flexFormFields` |
| `record` | Create and edit a record | `table`, `fields` |
| `module` | Open a backend module and check for errors | `moduleIdentifier` |

```json
{ "id": "tc-001", "name": "Text element", "targetType": "content_element", "ctype": "text",
  "fields": { "header": "QA Text" }, "expectedFrontendText": ["QA Text"] }
```

```json
{ "id": "tc-002", "name": "News record", "targetType": "record", "table": "tx_news_domain_model_news",
  "fields": { "title": "QA News" } }
```

```json
{ "id": "tc-003", "name": "Dashboard opens", "targetType": "module", "moduleIdentifier": "dashboard" }
```

## The "steps" case type

Use `steps` for anything the built-in types cannot express. Steps run in order in a browser.

```json
{ "id": "tc-004", "name": "Editor cannot see Info", "targetType": "steps", "steps": [
  { "action": "login", "as": "editor" },
  { "action": "expectHidden", "selector": "[data-modulemenu-identifier=\"web_info\"]" }
] }
```

| Step | Fields | What it does |
|---|---|---|
| `login` | `as`: `admin` (default) or `editor` | Log in to the backend. Without it, steps log in as admin when needed. |
| `gotoModule` | `name`: module id or menu title | Open a backend module, e.g. `"web_layout"` or `"Page"`. |
| `gotoUrl` | `path`, `area`: `frontend` (default) or `backend` | Open a URL. Relative paths use `QA_BASE_URL`. |
| `click` | `text`, or `role` + `text`, or `label`, or `selector` | Click a button, link, tab or text. |
| `fill` | `label` or `fieldName` or `selector`, `value` | Type into a field. `fieldName` is the TCA field, e.g. `"header"`. |
| `select` | `label` or `fieldName`, `option` | Choose an option in a dropdown. |
| `check` | `label` or `fieldName`, `checked` (default true) | Tick or untick a checkbox. |
| `save` | none | Click the Save button. |
| `expectVisible` | `text` or `selector` | Fail if it is not visible. |
| `expectHidden` | `text` or `selector` | Fail if it is visible. |
| `expectText` | `text` | Fail if the text is not on the page. |
| `expectNoErrors` | none | Fail on TYPO3/PHP errors or HTTP errors. |
| `expectStatus` | `status` | Check the HTTP status of the last `gotoUrl`. |
| `screenshot` | `name` | Save a screenshot. |
| `createRecord` | `table`, `values`, optional `pid` | Create a record with the TYPO3 CLI and track it for cleanup. Without `pid`, uses the selected site root or `QA_PARENT_PID`. `table: "pages"` creates a page. |

Notes:
- The runner looks inside the backend content iframe automatically.
- `{{runId}}` in any text is replaced by the run ID. A page created with `createRecord` gets the slug `/qa-agent-<runId>`.
- Records created with `createRecord` are removed by cleanup. Records you create through the UI are not tracked, so prefer `createRecord` or delete them in later steps.
- The editor login needs `QA_EDITOR_USER` / `QA_EDITOR_PASSWORD` (`npx qa-agent doctor --create-user --role editor`).

## Compare and code checks

These are separate commands, not plan cases:
- `npx qa-agent compare <baselineUrl> <candidateUrl>`
- `npx qa-agent code <extensionPath>`

See `examples.md` for full plans.
