# TYPO3 QA Agent

## What it does

TYPO3 QA Agent tests a TYPO3 website (v12, v13 or v14) in the backend, like a QA tester would.
It creates content elements, plugins and records, checks the frontend, opens backend modules, and writes an HTML report.
It can also compare two TYPO3 versions, for example before and after an upgrade.
All test data is tagged and removed at the end.

## Quick start

Add the skill, then ask your agent. For example: "test the header element" or "do whole testing".

The repository is private, so git needs access to it.

```bash
npx skills add https://github.com/vivek-nitsan/typo3-qa-agent --skill typo3-qa
```

Or copy `skills/typo3-qa` into the TYPO3 project:

- Cursor: `.cursor/skills/typo3-qa`
- Shared agent skills: `.agents/skills/typo3-qa`
- Grok Build: `.grok/skills/typo3-qa` or `.claude/skills/typo3-qa`

The agent runs `scripts/qa.sh` from inside the TYPO3 project. On first use it installs the runner into `~/.typo3-qa-agent`, detects the project, site URL and TYPO3 CLI, and stores settings in `<project>/.qa-agent/.env`. It asks once before installing the companion extension into the project.

Any agent that can read `SKILL.md` and run shell commands can use it.

### Manual setup (optional)

1. Install and check your environment:
   ```bash
   npm install
   npx qa-agent doctor --fix
   ```

2. Install the companion extension into your TYPO3 project:
   ```bash
   npx qa-agent install-extension /path/to/typo3-project
   ```
   This copies the extension to `<projectDir>/packages/qa_agent` and installs it with DDEV.

3. Edit `.env` (created in step 1, never commit it):
   ```dotenv
   QA_BASE_URL=https://my-project.ddev.site
   QA_TYPO3_CLI=ddev exec vendor/bin/typo3
   QA_PROJECT_DIR=/path/to/typo3-project
   ```
   `QA_PROJECT_DIR` is the TYPO3 project folder. Set it when qa-agent is not inside that folder.
   To keep settings per project, pass `--env-file <project>/.qa-agent/.env` or set `QA_ENV_FILE`.

4. Create the QA backend user:
   ```bash
   npx qa-agent doctor --create-user
   ```
   This creates the user `qa_bot` and saves its login to `.env`.

5. Run the tests:
   ```bash
   npx qa-agent test --all
   ```
   Open the `report.html` path printed at the end.

## Common commands

| Command | What it does |
|---|---|
| `npx qa-agent test "test text element"` | Test only what you ask for. Record tables are tested only when you name them, e.g. `test news records`. |
| `npx qa-agent test --all` | Test content elements, plugins, record tables and backend modules. |
| `npx qa-agent compare <oldUrl> <newUrl>` | Compare two TYPO3 sites or versions. The first site is only read. |
| `npx qa-agent code packages/my_extension` | Check extension code with PHPStan, PHPUnit and Infection (only when asked). |
| `npx qa-agent doctor` | Check setup, DDEV and backend login. |

## Use in Cursor / Grok / cloud

- Add the skill, then ask your agent, for example: "do whole testing" or "compare v13 and v14".
- In cloud agents without DDEV, leave `QA_TYPO3_CLI` empty. The agent then uses the backend UI.
- No API key is needed.

## Troubleshooting

| Problem | Fix |
|---|---|
| DDEV says `could not find a project` | Set `QA_PROJECT_DIR=/path/to/typo3-project` in `.env`, or run qa-agent from the project folder. |
| `Your login attempt did not succeed` | Run `npx qa-agent doctor --create-user`. Without the CLI, create the user in **System > Backend Users** and put the login in `.env`. |
| TYPO3 says a `qa:` command is not defined | Run `ddev exec vendor/bin/typo3 cache:flush`. If it is still missing, run `npx qa-agent install-extension <projectDir>` again. |
| Composer cannot find `nitsan/typo3-qa-agent` in DDEV | The extension must be inside the project. Use `npx qa-agent install-extension <projectDir>`, not a path outside the project. |
| QA page is in the wrong site, or the Page module shows `NullSite` | By default, QA data goes under the root page of the first discovered site. Set `QA_SITE=camino` (site identifier or site base URL), or `QA_PARENT_PID=33` to choose a specific parent page. Without the CLI, the UI fallback uses the site matching `QA_BASE_URL`. `QA_PARENT_PID` takes priority if both are set. After updating the companion extension, reinstall it into your project and flush the TYPO3 cache. |
| A content element is hidden from the New Content Element wizard | Discovery checks the QA parent page's TSconfig. General plans leave out hidden items. An explicitly requested item that is still allowed by TCEFORM is created through the record edit form; items removed by TCEFORM are skipped. Use `--force-hidden` to include hidden but allowed items in general plans. The HTML report lists these under **Not available on this page**. |
| `site error (likely not a QA-agent problem)` | An extension caused the error shown in the report. The issue names the extension and the file and line. |
| Discovery reports `unknown` | The backend UI could not read that part. Install the companion extension for full discovery. |

## Advanced

### Manual extension install
From the TYPO3 project root:
```bash
mkdir -p packages
rsync -a --delete /path/to/typo3-qa-agent/ns_qa_agent/ packages/qa_agent/
ddev composer config repositories.qa-agent '{"type": "path", "url": "packages/qa_agent", "options": {"symlink": true}}'   # only if packages/* is not already a path repository
ddev composer require nitsan/typo3-qa-agent:@dev
ddev exec vendor/bin/typo3 extension:setup --extension=qa_agent
ddev exec vendor/bin/typo3 cache:flush
```

### Discovery
- With the companion extension, discovery uses the TYPO3 CLI.
- Without it, or with `--ui-fallback`, discovery reads the backend UI.
- If the CLI command fails, the agent falls back to the UI and says so.
- If the CLI output has unexpected values, the agent fixes them and prints warnings. It does not fall back.
- `QA_MAX_CASES` limits the number of test cases in whole testing (default 40).

### QA backend users
- `doctor` and `test` check the backend login first.
- `npx qa-agent doctor --create-user` creates `qa_bot` if needed. The password is random and passed through stdin, never on the command line.
- For permission testing: `npx qa-agent doctor --create-user --role editor`, then `npx qa-agent test "test text element" --role editor`. The editor login is saved as `QA_EDITOR_USER` / `QA_EDITOR_PASSWORD`.
- `--reset-password` resets a password only for a user that qa-agent created.
- User creation is refused when TYPO3 runs in Production context.

### Cloud and staging
1. Set `QA_BASE_URL` to the staging URL and add its host to `QA_ALLOWED_HOSTS`.
2. Leave `QA_TYPO3_CLI` empty, or use SSH, e.g. `ssh user@staging "cd /var/www && vendor/bin/typo3"`.
3. Run `npx qa-agent test --all`.

### Code quality and tests
- `npx qa-agent code packages/my_extension` runs PHPStan, PHPUnit and Infection. It uses `Build/Scripts/runTests.sh` when the extension has it.
- `npx qa-agent test --all --code packages/my_extension` adds the code check to whole testing.
- `npx qa-agent doctor --with-testing-skill` installs the optional [typo3-testing-skill](https://github.com/lufox-digital/typo3-testing-skill) for writing unit tests.

### Accessibility
Frontend pages are checked with axe-core. Results are warnings by default. `--a11y-strict` fails the run on serious or critical issues.

### Other options
- `--keep` keeps the test data so you can look at it.
- `--dry-run` shows the plan without writing to TYPO3.

### Lower-level commands
- `npx qa-agent discover --out qa-reports/discovery.json`
- `npx qa-agent plan -d qa-reports/discovery.json -i "<instruction>" -o qa-reports/plan.json`
- `npx qa-agent run -p qa-reports/plan.json --run-id <id>`
- `npx qa-agent report -i <results.json> -o <report.html>`
- `npx qa-agent cleanup --run-id <id> [--manifest <qa-manifest.json>] [--hard]`

### Safety
- Writes only run on allowed hosts (`localhost`, `127.0.0.1`, `*.ddev.site`, `*.local` by default, plus `QA_ALLOWED_HOSTS`).
- Writes are refused when `TYPO3_CONTEXT=Production`.
- Test data is tagged `[QA-AGENT <runId>]`. Cleanup removes only data from that run.

### Optional AI providers
The default is `QA_AI_PROVIDER=rules`, which needs no API key. For headless runs you can set `grok` (with `XAI_API_KEY`), `cursor` (Cursor CLI) or `auto`.

### Development
```bash
npm run typecheck
npm test
```
