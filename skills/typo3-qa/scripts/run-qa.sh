#!/usr/bin/env bash
set -euo pipefail
npx qa-agent test "${@:-Test standard content elements}"
