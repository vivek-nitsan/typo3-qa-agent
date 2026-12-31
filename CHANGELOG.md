# Changelog

## 2.2.0

- Content elements, Plugins and Records open a picker before planning: items are grouped by extension and tagged Core, Third-party or Custom, with filters, search, group selection and the last choice remembered per project.
- Planned checklists are grouped by extension; instructions support "core", "custom", "third-party"/"TER" and extension keys. Discovery shows the same source tags.
- Dashboard discovery now uses the selected project's settings, like test runs do.

## 2.1.2

- Local https sites (DDEV/mkcert, e.g. *.ddev.site) now work in Test connection and compare: the local mkcert CA is trusted automatically, and local hosts accept dev certificates.

## 2.1.1

- Start the dashboard as a standalone app with `npm start`; first run opens Projects with automatic project detection. Fixed language setup for the new-content wizard, hidden coverage output for single-item tests, and fixed the dashboard header overlapping content.

## 2.1.0

- Local QA dashboard: `qa-agent ui` / `qa.sh ui`. Projects, settings, run with checklist, live progress, reports, discovery.
- Dashboard settings: max test cases, and "keep QA user between runs" (default off).
- Case-limit warning is also shown in the dashboard progress and report view.
- Compare adds a read-only backend comparison (extensions, sites, content types, plugins, tables and counts, pages, backend groups, TSconfig, TypoScript) and a grid-to-container check. Set `QA_OLD_PROJECT_DIR` and `QA_NEW_PROJECT_DIR`.
- `qa.sh retest` creates the QA user again when it was removed after the previous run.
- Fixed the PHP helper on classic installs whose CLI is `php typo3/sysext/core/bin/typo3`.

## 2.0.0

- No extension is installed into the TYPO3 project. A standalone PHP helper (`runner/php/qa-helper.php`) does discovery, fixtures, cleanup and QA users on Composer and classic installs.
- Setup page and `setup --cli` / flags for local, staging vs live, and upgrade. HTTP basic auth per site.
- Cleanup removes the QA backend users and groups it created, unless `--keep-user` or `QA_KEEP_USER=1`. Created users are listed in `qa-manifest.json`.
- `qa.sh` is pinned to a release tag. `qa.sh update` or `QA_AGENT_VERSION=latest` moves to a newer release. Reports show the runner version and commit.
- Whole testing warns when the case limit stops full coverage, and reports tested/possible per group.
- Classic (non-Composer) installs are detected.
