# TYPO3 QA Agent: advanced usage

You don't need this page for normal use. The dashboard (`npm start`) and the skill set everything up by themselves.

## Manual setup

1. Install and check your environment:
   ```bash
   npm install
   npx qa-agent doctor --fix
   ```

2. Edit `.env`, or better `<project>/.qa-agent/.env` (never commit it):
   ```dotenv
   QA_BASE_URL=https://my-project.ddev.site
   QA_TYPO3_CLI=ddev exec vendor/bin/typo3
   QA_PROJECT_DIR=/path/to/typo3-project
   ```
   `QA_PROJECT_DIR` is the TYPO3 project folder. Set it when qa-agent is not inside that folder.
   To keep settings per project, pass `--env-file <project>/.qa-agent/.env` or set `QA_ENV_FILE`.
   Discovery, fixtures, cleanup and QA users use the standalone PHP helper (`runner/php/qa-helper.php`). Nothing is installed into the TYPO3 project.

3. Create the QA backend user:
   ```bash
   npx qa-agent doctor --create-user
   ```
   This creates the user `qa_bot` and saves its login to the env file.

4. Run the tests:
   ```bash
   npx qa-agent test --all
   ```
   Open the `report.html` path printed at the end.

## Common commands

| Command | What it does |
|---|---|
| `npx qa-agent ui` | Open the local dashboard (projects, settings, mixed picker, reports). |
| `npx qa-agent test "test text element"` | Test only what you ask for. Named CType or list_type keys such as `dce_dceuid18` are planned first. Record tables are tested only when you name them, e.g. `test news records`. |
| `npx qa-agent test --all` | Test content elements, plugins, record tables and backend modules. |
| `npx qa-agent compare <oldUrl> <newUrl>` | Compare two TYPO3 sites or versions. The first site is only read. |
| `npx qa-agent code packages/my_extension` | Check extension code with PHPStan, PHPUnit and Infection (only when asked). |
| `npx qa-agent doctor` | Check setup, DDEV and backend login. |

## Use in Cursor / Grok / cloud

- Add the skill, then ask your agent, for example: "do whole testing" or "compare v13 and v14".
- In cloud agents without DDEV, leave `QA_TYPO3_CLI` empty. The agent then uses the backend UI.
- The default planner (`QA_AI_PROVIDER=rules`, dashboard **None**) needs no API key.
- Optional planning: set **Settings > AI** to Cursor or Grok, or set `QA_AI_PROVIDER=cursor` with `CURSOR_API_KEY`, or `QA_AI_PROVIDER=grok` with `XAI_API_KEY`. Use **Test AI** in the dashboard to check the provider. Saving settings keeps a stored key when the field is left empty.

## Troubleshooting

| Problem | Fix |
|---|---|
| DDEV says `could not find a project` | Set `QA_PROJECT_DIR=/path/to/typo3-project` in the env file, or run qa-agent from the project folder. |
| `Your login attempt did not succeed` | Run `npx qa-agent doctor --create-user`. Without the CLI, create the user in **System > Backend Users** and put the login in the env file. |
| The PHP helper cannot start TYPO3 | Check `QA_TYPO3_CLI` and `QA_PROJECT_DIR`. Classic installs can use `php typo3/sysext/core/bin/typo3`. If the CLI is empty, discovery falls back to the backend UI. |
| QA page is in the wrong site, or the Page module shows `NullSite` | By default, QA data goes under the root page of the site that matches `QA_BASE_URL`. Set `QA_SITE=camino` (site identifier or site base URL), or `QA_PARENT_PID=33` to choose a specific parent page. `QA_PARENT_PID` takes priority if both are set. |
| A content element is hidden from the New Content Element wizard | Discovery checks the QA parent page's TSconfig. General plans leave out hidden items. An explicitly requested item that is still allowed by TCEFORM is created through the record edit form; items removed by TCEFORM are skipped. Use `--force-hidden` to include hidden but allowed items in general plans. The HTML report lists these under **Not available on this page**. |
| A DCE (`dce_*`) is missing from the wizard | On TYPO3 14 the wizard only shows the selected category. The runner opens the main content column (`colPos=0`), switches to the DCE category, and matches ids such as `dce_dce_dceuid18`. If the item is still missing, the edit-form fallback checks the saved CType and reports the FormEngine error. |
| `site error (likely not a QA-agent problem)` | An extension caused the error shown in the report. The issue names the extension and the file and line. |
| Discovery reports `unknown` | The backend UI could not read that part. Check the TYPO3 CLI, or run with `--ui-fallback` and inspect the backend. |
| Cursor planning fails | Install `cursor-agent`, set `CURSOR_API_KEY`, and use **Test AI**. On error the runner falls back to the rules planner. |

## Advanced

### Discovery
- With a TYPO3 CLI, discovery uses the standalone PHP helper. The helper is copied into the project for the call and deleted afterwards.
- Without the CLI, or with `--ui-fallback`, discovery reads the backend UI.
- If the CLI command fails, the agent falls back to the UI and says so.
- If the CLI output has unexpected values, the agent fixes them and prints warnings. It does not fall back.
- Discovery is reused for 10 minutes when the cache is fresh.
- `QA_MAX_CASES` limits the number of test cases in whole testing (default 40).
- `QA_WORKERS` (default 3) runs cases in parallel. Each worker uses its own QA sub-page.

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
The default is `QA_AI_PROVIDER=rules`, which needs no API key. For headless runs you can set `cursor` (with `CURSOR_API_KEY` and the Cursor CLI), `grok` (with `XAI_API_KEY`) or `auto`. Plans stay limited to items found in discovery. Failed cases include a short likely cause and fix.

### Development
```bash
npm run typecheck
npm test
```
