#!/usr/bin/env bash
set -euo pipefail

# Idempotent setup script for local DDEV, plain PHP, or cloud agent VMs.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "${ROOT_DIR}"

echo "==> Checking Node.js..."
NODE_MAJOR=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "${NODE_MAJOR}" -lt 20 ]; then
  echo "ERROR: Node.js 20+ is required (found $(node -v))."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "==> Installing npm dependencies..."
  npm install --no-audit --no-fund
fi

echo "==> Ensuring Playwright Chromium is installed..."
if [ "$(uname -s)" = "Linux" ]; then
  npx playwright install chromium --with-deps >/dev/null 2>&1 || npx playwright install chromium
else
  npx playwright install chromium
fi

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo "==> Created .env from .env.example"
fi

# Auto-detect TYPO3 CLI
if command -v ddev >/dev/null 2>&1 && [ -d .ddev ]; then
  echo "==> Detected DDEV environment (recommended QA_TYPO3_CLI="ddev exec vendor/bin/typo3")"
elif [ -x vendor/bin/typo3 ]; then
  echo "==> Detected local vendor/bin/typo3"
else
  echo "==> No local TYPO3 CLI detected (will use backend UI fallback — ideal for cloud agents & staging URLs)"
fi

EXTRA_FLAGS=()
for arg in "$@"; do
  case "$arg" in
    --with-code-tools) EXTRA_FLAGS+=(--with-code-tools) ;;
    --with-testing-skill) EXTRA_FLAGS+=(--with-testing-skill) ;;
  esac
done
npx qa-agent doctor "${EXTRA_FLAGS[@]}"
