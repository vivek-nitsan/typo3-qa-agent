# TYPO3 Backend QA/QC Agent

An autonomous TYPO3 Backend QA/QC Agent and Upgrade Comparison tool built with a companion TYPO3 extension (`nitsan/typo3-qa-agent`), Playwright + TypeScript runner, and **dual AI support for xAI Grok and Cursor (IDE Skill + Headless CLI)**, plus a deterministic rule-based fallback.

## What It Does

1. **Mode 1 — Autonomous QA Test Run**
   - Discovers TYPO3 version, PHP version, sites/languages, all core & custom Content Elements (with TCA fields, validation rules, required/min/max/items), plugins (both legacy `list_type` and modern `CType` with FlexForm XML parsed into fields), installed extensions, backend modules, and optional BE user permissions.
   - Generates positive, edge-case, plugin, and full CRUD lifecycle test plans from natural-language instructions (e.g. *"Test all content elements"*, *"Test the News extension"*, *"Verify all custom content elements"*).
   - Logs into the real TYPO3 backend, creates an isolated page tagged `[QA-AGENT <runId>]`, drives the real New Content Element Wizard and FormEngine, verifies flash messages, DB values, and frontend rendering, captures screenshots/console/network/PHP errors, and cleans up all tagged test records.
2. **Mode 2 — Upgrade & Version Comparison (Any Two TYPO3 Versions)**
   - Compares **any source version against any target version** (e.g. v12 → v14, v13 → v14, or the same version before/after an extension update).
   - Treats the baseline as **strictly read-only**, crawls frontend pages (`sitemap.xml` or internal links), runs `pixelmatch` visual screenshot diffs, normalized text/DOM diffs, HTTP/console/network error diffs, and discovery inventory diffs (including `list_type` → `CType` plugin migrations).
   - Produces a parity score (0–100%), prioritized `P0/P1/P2` fix list, side-by-side HTML diff report, and verdict (`matches`, `matches with minor differences`, or `regressions found`).

## AI Providers (Grok + Cursor + Rules)

Choose via `QA_AI_PROVIDER` in `.env` or `--provider`:

| Provider | How it works | Env / Setup |
| --- | --- | --- |
| **Grok** (`grok`) | Default AI provider when `XAI_API_KEY` is set. Uses xAI's OpenAI-compatible API (`https://api.x.ai/v1`, default model `grok-4.7`). Also works with any OpenAI-compatible endpoint via `QA_AI_BASE_URL` + `QA_AI_API_KEY`. | `XAI_API_KEY=xai-...`<br>`QA_AI_MODEL=grok-4.7` |
| **Cursor IDE** (Skill) | Inside Cursor IDE, `.cursor/skills/typo3-qa/SKILL.md` lets Cursor read `discovery.json`, write `plan.json` itself, and run `qa-agent plan --from-file` / `qa-agent compare --verdict-from-file` with **no API key needed**. | Open repo in Cursor IDE |
| **Cursor CLI** (`cursor`) | Headless Cursor CLI (`cursor-agent -p ... --output-format json`, or `agent`). | Install `cursor-agent` and sign in |
| **Rule-based** (`rules`) | Deterministic field-type-aware planner and upgrade diff classifier. Always works offline with no API key. | No setup required |
| **Auto** (`auto`, default) | Uses **Grok** if `XAI_API_KEY` is set → else **Cursor CLI** if installed → else **Rule-based**. | `QA_AI_PROVIDER=auto` |

Every generated HTML report clearly badges the provider and model used (e.g. `AI: Grok grok-4.7`, `AI: Cursor CLI`, `AI: Cursor IDE`, or `AI: Rule-based`).

## Supported TYPO3 Versions

- **TYPO3 v12.4** (adapter `runner/adapters/v12.ts`)
- **TYPO3 v13.4** (adapter `runner/adapters/v13.ts` — verified live on TYPO3 13.4.42)
- **TYPO3 v14.x** (adapter `runner/adapters/v14.ts` — verified live on TYPO3 14.3.14)
- Changelog knowledge files (`runner/changelog/12-to-13.json`, `13-to-14.json`) chain automatically between any two major versions.

---

## Setup on a DDEV TYPO3 Project (e.g. `v14compo` / `v12compo`)

### 1. Install the companion extension via Composer path repository

From your DDEV TYPO3 project root (e.g. `/Users/nitsan/www/T3Planet/v14/v14compo`):

```bash
ddev composer config repositories.qa-agent '{"type": "path", "url": "/path/to/typo3-qa-agent/ns_qa_agent", "options": {"symlink": true}}'
ddev composer require nitsan/typo3-qa-agent:@dev
ddev exec vendor/bin/typo3 cache:flush
```

Verify the companion CLI command works:

```bash
ddev exec vendor/bin/typo3 qa:discover --json | head -n 20
```

### 2. Install the QA Agent Runner

From the `typo3-qa-agent` repository root:

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

### 3. Configure `.env`

Edit `.env` (never commit it):

```dotenv
QA_BASE_URL=https://v14compo.ddev.site
QA_BE_USER=qa_bot
QA_BE_PASSWORD=your-dedicated-qa-password
QA_TYPO3_CLI=ddev exec vendor/bin/typo3
QA_ALLOWED_HOSTS=localhost,127.0.0.1,*.ddev.site

# AI provider: auto | grok | cursor | rules
QA_AI_PROVIDER=auto
XAI_API_KEY=your-xai-api-key
QA_AI_MODEL=grok-4.7
```

*(Create a dedicated backend user `qa_bot` in TYPO3 rather than using a personal admin password.)*

### 4. Run Commands

```bash
# 1. Discover project structure (CTypes, plugins, FlexForms, extensions, modules)
npx qa-agent discover --out qa-reports/discovery.json

# 2. Generate a test plan (Grok / Cursor CLI / Rules, or --from-file from Cursor IDE)
npx qa-agent plan -d qa-reports/discovery.json -i "Test all standard content elements and News plugin" -o qa-reports/plan.json

# 3. Execute tests in the real backend & verify frontend (also writes HTML report)
npx qa-agent run -p qa-reports/plan.json -d qa-reports/discovery.json --run-id demo01

# 4. Clean up only records tagged [QA-AGENT demo01]
npx qa-agent cleanup --run-id demo01 --hard

# 5. Compare ANY two TYPO3 versions (baseline is strictly read-only)
npx qa-agent compare \
  --baseline https://v12compo.ddev.site \
  --candidate https://v14compo.ddev.site \
  --baseline-discover qa-reports/v12-discovery.json \
  --candidate-discover qa-reports/v14-discovery.json \
  --run-id v12-vs-v14

# 6. Re-render a standalone HTML report from any results JSON
npx qa-agent report -i qa-reports/qa-demo01/results.json -o qa-reports/custom-report.html
```

### Example Natural-Language Instructions

- `"Test all available content elements."`
- `"Test the News extension."`
- `"Verify all custom content elements."`
- `"Test text, bullets, and html content elements."`

---

## Safety Guardrails

- **Host allowlist**: Write operations (`run`, `qa:fixture`, `qa:cleanup`) are blocked unless the URL host matches `QA_ALLOWED_HOSTS` (defaults: `localhost`, `127.0.0.1`, `*.ddev.site`, `*.local`).
- **Production refusal**: Both the Node runner and the PHP companion commands refuse writes when `TYPO3_CONTEXT=Production`.
- **Tagged isolation**: Every created page and content element is tagged `[QA-AGENT <runId>]`. `cleanup` requires a `--run-id` and only deletes records carrying that exact tag.
- **Dry-run mode**: Pass `--dry-run` to `run` or `cleanup` to preview actions without modifying the database.
- **Secret redaction**: Passwords and API keys are loaded from `.env` only and stripped from logs and reports.

## Project Structure

```
typo3-qa-agent/
├── .cursor/skills/typo3-qa/    # Cursor IDE Agent Skill + helper script
├── bin/qa-agent.mjs            # CLI executable entry
├── ns_qa_agent/                # Companion TYPO3 extension (qa:discover, qa:fixture, qa:cleanup)
├── runner/
│   ├── ai/                     # Grok (xAI), Cursor CLI, Rule-based, Provider router
│   ├── adapters/               # Version-aware selectors & helpers (v12, v13, v14)
│   ├── changelog/              # Version step knowledge (12-to-13, 13-to-14)
│   ├── qa/                     # discover, plan, run, cleanup
│   ├── compare/                # crawl, pixel/text/inventory diff, compare orchestrator
│   ├── report/                 # Self-contained HTML report generator
│   ├── cli.ts                  # Commander CLI
│   ├── config.ts               # .env loader, safety guards, redaction
│   └── types.ts                # Zod schemas & TypeScript types
└── tests/                      # Unit tests (AI providers, safety, changelog, HTML reports)
```

## Running Unit Tests

```bash
npm run typecheck
npm test
```
