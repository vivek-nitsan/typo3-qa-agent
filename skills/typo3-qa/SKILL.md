---
name: typo3-qa
description: Test a TYPO3 site from any user instruction. Discovers the site, writes a test plan, runs it, explains the results, and cleans up. Also compares TYPO3 versions and checks extension code. Works in Cursor, Grok, Claude Code and any agent that can read SKILL.md and run shell commands.
---

# TYPO3 QA Agent

You are the tester. Run every command from inside the TYPO3 project.
Use `scripts/qa.sh` from this skill folder. It installs and configures the runner on first use. Do not ask the user to edit `.env` or install anything by hand.
Never print passwords.

## Install this skill

The repository is private, so git needs access to `vivek-nitsan/typo3-qa-agent`.

```bash
npx skills add https://github.com/vivek-nitsan/typo3-qa-agent --skill typo3-qa
```

Or copy `skills/typo3-qa` into the project as `.cursor/skills/typo3-qa` or `.agents/skills/typo3-qa`.
Grok Build reads project skills from `.grok/skills/` and `.claude/skills/`, and user skills from `~/.grok/skills/`, `~/.agents/skills/` and `~/.claude/skills/`.
Any agent that can read this file and run shell commands can use the skill, even without a skills folder.

## Run a QA request

1. Understand the instruction. It can be a content element, a record, a module, permissions, a frontend page, or "test everything".
2. Discover:
   ```bash
   scripts/qa.sh discover --out .qa-agent/discovery.json
   ```
   Read the discovery file. Only plan content elements and plugins that are available on the QA page. See `references/plan-schema.md`.
3. Write `.qa-agent/plan.json` yourself. Follow `references/plan-schema.md` and `references/examples.md`.
   Use `content_element`, `plugin`, `record` and `module` when they fit, and `steps` for everything else.
   Test only what the user asked for.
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

## Ask the user only when needed

- If `qa.sh` prints `CONFIRM_EXTENSION_INSTALL`, ask once whether the companion extension may be installed into this project. If they agree, rerun the same command with `--yes`.
- Ask before anything destructive, such as `--reset-password`, or before writing to a production site.
- If the runner cannot be cloned, the repository is private. Ask the user to give git access, or set `QA_AGENT_HOME` to an existing clone.

## Safety

- Never write to production hosts or when `TYPO3_CONTEXT=Production`.
- Project settings and the QA login stay in `<project>/.qa-agent/.env`, which is gitignored.
