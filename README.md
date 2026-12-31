# TYPO3 QA Agent

A skill for Cursor and Grok that tests your TYPO3 site (v12, v13, v14) like a QA tester: content elements, plugins, records, backend modules and the frontend. It writes a report and removes its test data afterwards.

## 1. Add the skill

Run this inside your TYPO3 project:

```bash
npx skills add git@github.com:vivek-nitsan/typo3-qa-agent --skill typo3-qa -a cursor -y
```

## 2. Ask in chat

Open the project in Cursor or Grok and ask, for example:

- "test the text element"
- "test news records"
- "do whole testing"
- "compare https://old.ddev.site and https://new.ddev.site"
- "check the code of packages/my_extension"

That's it. On the first run it sets itself up: it finds your DDEV site, asks once to install its helper extension, and creates a `qa_bot` login. Settings are kept in `<project>/.qa-agent/` (already added to `.gitignore`).

## Safety

- Only runs on local or staging sites (`*.ddev.site`, `localhost`, `*.local`). Never writes to Production.
- Creates its own test pages and deletes them afterwards.
- No API key needed.

Manual setup, options and troubleshooting: [docs/ADVANCED.md](docs/ADVANCED.md)
