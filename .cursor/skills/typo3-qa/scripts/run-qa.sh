#!/usr/bin/env bash
set -euo pipefail

INSTRUCTION="${1:-Test standard content elements and plugins}"
RUN_ID="${2:-$(date -u +%Y%m%d-%H%M%S)}"

echo "==> [1/4] Discovering TYPO3 project..."
npx qa-agent discover --out "qa-reports/discovery-${RUN_ID}.json"

echo "==> [2/4] Generating test plan..."
npx qa-agent plan   --discover "qa-reports/discovery-${RUN_ID}.json"   --instruction "${INSTRUCTION}"   --out "qa-reports/plan-${RUN_ID}.json"

echo "==> [3/4] Running Playwright QA suite (runId=${RUN_ID})..."
npx qa-agent run   --plan "qa-reports/plan-${RUN_ID}.json"   --discover "qa-reports/discovery-${RUN_ID}.json"   --run-id "${RUN_ID}"

echo "==> [4/4] Cleaning up tagged QA records..."
npx qa-agent cleanup --run-id "${RUN_ID}" --hard

echo "Done! Report: qa-reports/qa-${RUN_ID}/report.html"
