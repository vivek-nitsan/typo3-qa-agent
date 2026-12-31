---
name: typo3-qa
description: Test a TYPO3 site from any user instruction. Discovers the site, writes a test plan, runs it, explains the results, and cleans up. Also compares TYPO3 versions and checks extension code. Works in Cursor, Grok, Claude Code and any agent that can read SKILL.md and run shell commands.
---

# TYPO3 QA Agent

You are the tester. Run every command from inside the TYPO3 project.
Use `scripts/qa.sh` from this skill folder. It installs and configures the runner on first use. Do not ask the user to edit `.env` or install anything by hand.
Never print passwords.

## Install this skill

```bash
npx skills add vivek-nitsan/typo3-qa-agent --skill typo3-qa
```

Or copy `skills/typo3-qa` into the project as `.cursor/skills/typo3-qa` or `.agents/skills/typo3-qa`.
Grok Build reads project skills from `.grok/skills/` and `.claude/skills/`, and user skills from `~/.grok/skills/`, `~/.agents/skills/` and `~/.claude/skills/`.
Any agent that can read this file and run shell commands can use the skill, even without a skills folder.

## Run a QA request

1. Understand the instruction. It can be a content element, a plugin, a DCE (`dce_*`), a record, a module, permissions, a frontend page, a mixed list, or "test everything".
2. Discover:
   ```bash
   scripts/qa.sh discover --out .qa-agent/discovery.json
   ```
   Read the discovery file. Only plan content elements and plugins that are available on the QA page. See `references/plan-schema.md`.
   When the user names CType or list_type keys, plan those exact discovery keys first. `test dce_dceuid18, dce_idsforimport and dce_dceuid13 plugins` means those three items only.
3. Write `.qa-agent/plan.json` yourself. Follow `references/plan-schema.md` and `references/examples.md`.
   Use `content_element`, `plugin`, `record` and `module` when they fit, and `steps` for everything else.
   Test only what the user asked for. A mixed request can include content elements, plugins and records in one plan.
4. Run:
   ```bash
   scripts/qa.sh run --plan .qa-agent/plan.json
   ```
   `scripts/qa.sh test "test header element"` is a shortcut that uses the built-in rules planner. Prefer your own plan.
   `scripts/qa.sh test --all` runs whole testing with the rules planner.
5. Read `results.json` in the run folder printed at the end. Tell the user what passed, what failed and why, which items are not available on the page, and the path to `report.html`.
6. `test` cleans up after itself. After `run`, use the cleanup command it prints, unless the user wants to keep the test data.

Other requests:
- Compare versions: `scripts/qa.sh compare <baselineUrl> <candidateUrl>`. The baseline is only read.
- Code quality, only when asked: `scripts/qa.sh code packages/<ext>`.
- Setup check: `scripts/qa.sh doctor`.

- If the user says "open QA dashboard", run `scripts/qa.sh ui` and give them the printed link.
- On the dashboard, Content elements, Plugins and Records can be ticked together and planned in one run.
- Upgrade or staging vs live compare also compares the backend when `QA_OLD_PROJECT_DIR` and `QA_NEW_PROJECT_DIR` are set.
- Optional planning AI is **None** by default. Cursor uses `CURSOR_API_KEY` and `cursor-agent`; Grok uses `XAI_API_KEY`. Never print API keys. If the provider fails, the rules planner is used.

## Ask the user only when needed

- If `qa.sh` prints `SETUP_REQUIRED` (exit 4), or the user asks for setup, staging vs live, or an upgrade test, run `scripts/qa.sh setup`. Values given in chat can be passed as flags (`scripts/qa.sh setup --non-interactive ...`); ask short follow-up questions for anything missing.
- Ask before anything destructive, such as `--reset-password`, or before writing to a production site.
- If the runner cannot be cloned, check the network, or set `QA_AGENT_HOME` to an existing clone.

## Safety

- Local hosts are allowed by default. A remote staging URL is allowed only after it is added in setup with the "this is not production" confirmation, which adds it to `QA_ALLOWED_HOSTS`. Live is always read-only.
- Never write when `TYPO3_CONTEXT=Production`.
- Nothing is installed into the TYPO3 project. The QA user created by the agent is removed at the end of each run unless `--keep-user`.
- Project settings, the QA login and optional API keys stay in `<project>/.qa-agent/.env`, which is gitignored.
