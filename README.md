# TYPO3 QA Agent

A skill for Cursor and Grok that tests your TYPO3 site (v12, v13, v14) like a QA tester: content elements, plugins, records, backend modules and the frontend. It writes a report and removes its test data afterwards.

## 1. Add the skill

Run this inside your TYPO3 project:

```bash
npx skills add vivek-nitsan/typo3-qa-agent --skill typo3-qa
```

## 2. Ask in chat

Open the project in Cursor or Grok and ask, for example:

- "test the text element"
- "test news records"
- "do whole testing"
- "compare https://old.ddev.site and https://new.ddev.site"
- "check the code of packages/my_extension"

That's it. On the first run it sets itself up: it finds your DDEV site and creates a `qa_bot` login. No extension is installed into your project. Composer and classic (non-Composer) installs both work. If something is missing, a setup page opens (`scripts/qa.sh setup`, or answer the questions in chat). Settings are kept in `<project>/.qa-agent/` (already added to `.gitignore`).

Prefer a screen? Run `scripts/qa.sh ui` to open the QA dashboard (settings, run, progress, reports).

## Safety

- Local hosts are allowed by default. A remote staging URL is allowed only after it is added in setup with the "this is not production" confirmation, which adds it to `QA_ALLOWED_HOSTS`. Live is always read-only.
- Creates its own test pages and deletes them afterwards, and removes the `qa_bot` user it created at the end of the run (keep it with `--keep-user`).
- No API key needed.

Manual setup, options and troubleshooting: [docs/ADVANCED.md](docs/ADVANCED.md)
