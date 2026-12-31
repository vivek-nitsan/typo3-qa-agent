# TYPO3 QA Agent

Tests your TYPO3 site (v12, v13, v14) like a QA tester: content elements, plugins, records, backend modules and the frontend. It writes a report and removes its test data afterwards.

## How to use

1. `git clone https://github.com/vivek-nitsan/typo3-qa-agent.git && cd typo3-qa-agent`
2. `npm install`
3. `npm start` — the dashboard opens in your browser.
4. Add your project in **Projects**, fill **Settings** (site URL, TYPO3 CLI, backend login), type what to test, and click **Run**.

On **Run** you can type an instruction such as `test dce_dceuid18` or tick Content elements, Plugins and Records together. **Settings > AI** can stay on **None**. Cursor or Grok is optional for planning; a key is stored in the project settings and is never shown back.

Needs Node.js 20+. Works with Composer and classic (non-Composer) TYPO3 installs. No extension is installed into your project. Settings are kept in `<project>/.qa-agent/` (gitignored).

## Also works from Cursor/Grok chat

Add the skill inside your TYPO3 project:

```bash
npx skills add vivek-nitsan/typo3-qa-agent --skill typo3-qa
```

Then ask, for example, "test the text element", "do whole testing", or "open QA dashboard".

## Safety

- Local hosts are allowed by default. A remote staging URL is allowed only after it is added in setup with the "this is not production" confirmation, which adds it to `QA_ALLOWED_HOSTS`. Live is always read-only.
- Creates its own test pages and deletes them afterwards, and removes the `qa_bot` user it created at the end of the run (keep it with `--keep-user`).
- The default planner needs no API key. Optional Cursor (`CURSOR_API_KEY`) or Grok (`XAI_API_KEY`) keys stay in `<project>/.qa-agent/.env`.

Manual setup, options and troubleshooting: [docs/ADVANCED.md](docs/ADVANCED.md)
