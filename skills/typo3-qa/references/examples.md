# Worked examples: instruction to plan.json

## 1. "Check the editor can't see the Info module"

```json
{
  "instruction": "Check the editor can't see the Info module",
  "testCases": [
    { "id": "tc-001", "name": "Editor cannot see Info", "targetType": "steps", "steps": [
      { "action": "login", "as": "editor" },
      { "action": "expectHidden", "selector": "[data-modulemenu-identifier=\"web_info\"]" },
      { "action": "screenshot", "name": "editor-menu" }
    ] },
    { "id": "tc-002", "name": "Admin can see Info", "targetType": "steps", "steps": [
      { "action": "login", "as": "admin" },
      { "action": "expectVisible", "selector": "[data-modulemenu-identifier=\"web_info\"]" }
    ] }
  ]
}
```

## 2. "Verify the news detail page shows the title"

```json
{
  "instruction": "Verify the news detail page shows the title",
  "testCases": [
    { "id": "tc-001", "name": "News detail shows title", "targetType": "steps", "steps": [
      { "action": "gotoUrl", "path": "/news/qa-news-article", "area": "frontend" },
      { "action": "expectStatus", "status": 200 },
      { "action": "expectText", "text": "QA News Article" },
      { "action": "expectNoErrors" }
    ] }
  ]
}
```
Use the real detail URL of your site.

## 3. "Create a page, add a header CE and check it on the frontend"

```json
{
  "instruction": "Create a page, add a header CE and check it on the frontend",
  "testCases": [
    { "id": "tc-001", "name": "Header on new page", "targetType": "steps", "steps": [
      { "action": "createRecord", "table": "pages", "values": { "title": "QA Steps Page" }, "pid": 1 },
      { "action": "login", "as": "admin" },
      { "action": "gotoModule", "name": "web_layout" }
    ] },
    { "id": "tc-002", "name": "Header element", "targetType": "content_element", "ctype": "header",
      "fields": { "header": "QA Header Title" }, "expectedFrontendText": ["QA Header Title"] }
  ]
}
```
The built-in `content_element` case creates its own QA page, adds the element and checks the frontend. Use it when you do not need custom steps.

## 4. "Check the RTE toolbar has the table button"

```json
{
  "instruction": "Check the RTE toolbar has the table button",
  "testCases": [
    { "id": "tc-001", "name": "RTE table button", "targetType": "steps", "steps": [
      { "action": "login", "as": "admin" },
      { "action": "gotoModule", "name": "web_layout" },
      { "action": "gotoUrl", "path": "/typo3/record/edit?edit[tt_content][2]=edit", "area": "backend" },
      { "action": "expectVisible", "selector": ".ck-toolbar button[data-cke-tooltip-text*=\"table\" i], .ck-toolbar .ck-insert-table-dropdown" },
      { "action": "screenshot", "name": "rte-toolbar" }
    ] }
  ]
}
```
Replace `2` with the UID of a text content element. The edit URL needs a token in some setups; opening the element from the Page module with `click` avoids that.

## 5. "Test the text and bullets elements"

```json
{
  "instruction": "Test the text and bullets elements",
  "testCases": [
    { "id": "tc-001", "name": "Text", "targetType": "content_element", "ctype": "text", "fields": { "header": "QA Text" }, "expectedFrontendText": ["QA Text"] },
    { "id": "tc-002", "name": "Bullets", "targetType": "content_element", "ctype": "bullets", "fields": { "header": "QA Bullets", "bodytext": "One\nTwo" }, "expectedFrontendText": ["QA Bullets"] }
  ]
}
```

## 6. "Make sure the frontend home page has no errors"

```json
{
  "instruction": "Make sure the frontend home page has no errors",
  "testCases": [
    { "id": "tc-001", "name": "Home page", "targetType": "steps", "steps": [
      { "action": "gotoUrl", "path": "/", "area": "frontend" },
      { "action": "expectStatus", "status": 200 },
      { "action": "expectNoErrors" }
    ] }
  ]
}
```

## 7. "Check that the editor can edit content on the QA page"

```json
{
  "instruction": "Check that the editor can edit content on the QA page",
  "testCases": [
    { "id": "tc-001", "name": "Editor edits text", "targetType": "steps", "steps": [
      { "action": "createRecord", "table": "pages", "values": { "title": "QA Editor Page" }, "pid": 1 },
      { "action": "login", "as": "editor" },
      { "action": "gotoModule", "name": "web_layout" },
      { "action": "expectNoErrors" },
      { "action": "screenshot", "name": "editor-page-module" }
    ] }
  ]
}
```

## 8. "Open the List module and check the search field is there"

```json
{
  "instruction": "Open the List module and check the search field is there",
  "testCases": [
    { "id": "tc-001", "name": "List search", "targetType": "steps", "steps": [
      { "action": "login", "as": "admin" },
      { "action": "gotoModule", "name": "records" },
      { "action": "expectVisible", "selector": "input[type=search], input[name*=\"search\" i]" },
      { "action": "expectNoErrors" }
    ] }
  ]
}
```
