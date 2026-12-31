# Changelog

## 2.0.0

- No extension is installed into the TYPO3 project. A standalone PHP helper (`runner/php/qa-helper.php`) does discovery, fixtures, cleanup and QA users on Composer and classic installs.
- Setup page and `setup --cli` / flags for local, staging vs live, and upgrade. HTTP basic auth per site.
- Cleanup removes the QA backend users and groups it created, unless `--keep-user` or `QA_KEEP_USER=1`. Created users are listed in `qa-manifest.json`.
- `qa.sh` is pinned to a release tag. `qa.sh update` or `QA_AGENT_VERSION=latest` moves to a newer release. Reports show the runner version and commit.
- Whole testing warns when the case limit stops full coverage, and reports tested/possible per group.
- Classic (non-Composer) installs are detected.
