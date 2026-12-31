#!/usr/bin/env bash
# Single entrypoint for the TYPO3 QA skill. Run it from inside a TYPO3 project.
# Usage: qa.sh [--yes] <setup|doctor|discover|plan|run|test|compare|code|cleanup|report> [args...]
set -euo pipefail

log() { printf '[qa.sh] %s\n' "$*" >&2; }
die() { log "$*"; exit 1; }

YES=0
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --yes|-y) YES=1 ;;
    *) ARGS+=("$arg") ;;
  esac
done
set -- "${ARGS[@]+"${ARGS[@]}"}"
SUB="${1:-}"
if [ -z "$SUB" ] || [ "$SUB" = "--help" ] || [ "$SUB" = "-h" ] || [ "$SUB" = "help" ]; then
  cat >&2 <<'EOF'
Usage: qa.sh [--yes] <command> [options]

Commands: setup, ui, doctor, discover, plan, run, test, compare, code, cleanup, report, update
Run this from inside a TYPO3 project. The first run installs the runner into
~/.typo3-qa-agent (or reuses QA_AGENT_HOME) and configures the current project.
EOF
  exit 0
fi

command -v node >/dev/null 2>&1 || die "Node.js 20+ is required but node was not found."
command -v git >/dev/null 2>&1 || die "git is required but was not found."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  die "Node.js 20+ is required (found $(node -v))."
fi

# ---------------------------------------------------------------------------
# 1. Runner home
# ---------------------------------------------------------------------------
AGENT_HOME="${QA_AGENT_HOME:-$HOME/.typo3-qa-agent}"
AGENT_HOME="${AGENT_HOME/#\~/$HOME}"

install_deps() {
  log "Installing runner dependencies in $AGENT_HOME ..."
  (cd "$AGENT_HOME" && npm install --no-audit --no-fund --loglevel=error) || die "npm install failed in $AGENT_HOME."
  if [ "$(uname -s)" = "Linux" ]; then
    (cd "$AGENT_HOME" && npx playwright install chromium --with-deps >/dev/null 2>&1) \
      || (cd "$AGENT_HOME" && npx playwright install chromium >/dev/null) \
      || die "Playwright Chromium installation failed."
  else
    (cd "$AGENT_HOME" && npx playwright install chromium >/dev/null) || die "Playwright Chromium installation failed."
  fi
}

if [ ! -f "$AGENT_HOME/runner/cli.ts" ]; then
  if [ -n "${QA_AGENT_HOME:-}" ]; then
    die "QA_AGENT_HOME=$AGENT_HOME does not contain the TYPO3 QA runner."
  fi
  log "Installing the TYPO3 QA runner into $AGENT_HOME ..."
  mkdir -p "$(dirname "$AGENT_HOME")"
  if ! git clone --quiet https://github.com/vivek-nitsan/typo3-qa-agent.git "$AGENT_HOME" >/dev/null 2>&1; then
    rm -rf "$AGENT_HOME"
    if ! git clone --quiet git@github.com:vivek-nitsan/typo3-qa-agent.git "$AGENT_HOME" >/dev/null 2>&1; then
      rm -rf "$AGENT_HOME"
      die "Could not clone https://github.com/vivek-nitsan/typo3-qa-agent. Check the network, or set QA_AGENT_HOME to an existing clone."
    fi
  fi
  install_deps
else
  # Pinned to a release tag. Nothing is pulled unless "qa.sh update" or QA_AGENT_VERSION=latest.
  if [ ! -d "$AGENT_HOME/node_modules" ] || [ ! -x "$AGENT_HOME/node_modules/.bin/tsx" ]; then
    install_deps
  fi
fi


# ---------------------------------------------------------------------------
# Version pin: use the release tag of this skill (VERSION next to the skill), or QA_AGENT_VERSION.
# ---------------------------------------------------------------------------
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
SKILL_VERSION=""
[ -f "$SKILL_DIR/VERSION" ] && SKILL_VERSION="$(tr -d '[:space:]' < "$SKILL_DIR/VERSION")"
[ -n "$SKILL_VERSION" ] || { [ -f "$AGENT_HOME/VERSION" ] && SKILL_VERSION="$(tr -d '[:space:]' < "$AGENT_HOME/VERSION")"; }
WANT="${QA_AGENT_VERSION:-}"
if [ "$SUB" = "update" ]; then
  WANT="${2:-latest}"
fi
[ -n "$WANT" ] || WANT="v${SKILL_VERSION:-2.0.0}"
if [ -d "$AGENT_HOME/.git" ] && [ -z "${QA_AGENT_HOME:-}" ]; then
  CURRENT_REF="$(git -C "$AGENT_HOME" describe --tags --exact-match 2>/dev/null || git -C "$AGENT_HOME" rev-parse --abbrev-ref HEAD)"
  if [ "$WANT" = "latest" ]; then
    if [ "$SUB" = "update" ] || [ -n "${QA_AGENT_VERSION:-}" ]; then
      git -C "$AGENT_HOME" fetch --tags --quiet >/dev/null 2>&1 || true
      LATEST_TAG="$(git -C "$AGENT_HOME" tag --list 'v*' --sort=-v:refname | head -n 1)"
      if [ -n "$LATEST_TAG" ] && [ "$LATEST_TAG" != "$CURRENT_REF" ]; then
        git -C "$AGENT_HOME" checkout --quiet "$LATEST_TAG" && install_deps
        log "Runner updated to $LATEST_TAG."
      fi
    fi
  elif [ "$CURRENT_REF" != "$WANT" ]; then
    if git -C "$AGENT_HOME" rev-parse -q --verify "refs/tags/$WANT" >/dev/null 2>&1 || git -C "$AGENT_HOME" fetch --tags --quiet >/dev/null 2>&1; then
      if git -C "$AGENT_HOME" rev-parse -q --verify "refs/tags/$WANT" >/dev/null 2>&1; then
        git -C "$AGENT_HOME" checkout --quiet "$WANT" && install_deps
      else
        log "Release tag $WANT not found; keeping the installed runner."
      fi
    fi
  fi
fi
if [ "$SUB" = "update" ]; then
  log "Runner: $(cat "$AGENT_HOME/VERSION" 2>/dev/null || echo unknown) at $(git -C "$AGENT_HOME" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  exit 0
fi

# ---------------------------------------------------------------------------
# 2. Current TYPO3 project
# ---------------------------------------------------------------------------
# Composer install (composer.json requires typo3/cms-core) or classic install (typo3conf/ + core sources).
is_typo3_project() {
  if [ -f "$1/composer.json" ] && grep -q '"typo3/cms-core"' "$1/composer.json"; then return 0; fi
  if [ -d "$1/vendor/typo3/cms-core" ]; then return 0; fi
  if [ -d "$1/typo3conf" ] && { [ -d "$1/typo3/sysext" ] || [ -e "$1/typo3_src" ]; }; then return 0; fi
  return 1
}

is_classic_project() {
  if [ -f "$1/composer.json" ] && grep -q '"typo3/cms-core"' "$1/composer.json"; then return 1; fi
  if [ -d "$1/vendor/typo3/cms-core" ]; then return 1; fi
  [ -d "$1/typo3conf" ]
}

PROJECT=""
CUR="$(pwd -P)"
while :; do
  if is_typo3_project "$CUR"; then PROJECT="$CUR"; break; fi
  PARENT="$(dirname "$CUR")"
  [ "$PARENT" = "$CUR" ] && break
  CUR="$PARENT"
done
if [ -z "$PROJECT" ]; then
  if [ -n "${QA_PROJECT_DIR:-}" ] && is_typo3_project "$QA_PROJECT_DIR"; then
    PROJECT="$(cd "$QA_PROJECT_DIR" && pwd -P)"
  else
    die "No TYPO3 project found. Run qa.sh from inside a TYPO3 project (Composer or classic with typo3conf/)."
  fi
fi

STATE="$PROJECT/.qa-agent"
ENV_FILE="$STATE/.env"
mkdir -p "$STATE"
chmod 700 "$STATE" 2>/dev/null || true

GITIGNORE="$PROJECT/.gitignore"
if [ ! -f "$GITIGNORE" ] || ! grep -Eq '^/?\.qa-agent/?$' "$GITIGNORE"; then
  if [ -f "$GITIGNORE" ] && [ -n "$(tail -c 1 "$GITIGNORE")" ]; then printf '\n' >> "$GITIGNORE"; fi
  printf '.qa-agent/\n' >> "$GITIGNORE"
fi

env_get() {
  [ -f "$ENV_FILE" ] || return 0
  local line
  line="$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\r}"
  case "$line" in
    \"*\") line="${line#\"}"; line="${line%\"}" ;;
    \'*\') line="${line#\'}"; line="${line%\'}" ;;
  esac
  printf '%s' "$line"
}

env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  if [ -f "$ENV_FILE" ]; then
    grep -Ev "^$key=" "$ENV_FILE" > "$tmp" || true
  fi
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

# DDEV project?
DDEV=0
if [ -f "$PROJECT/.ddev/config.yaml" ] && command -v ddev >/dev/null 2>&1; then DDEV=1; fi

detect_url() {
  local url=""
  if [ "$DDEV" = "1" ]; then
    url="$(cd "$PROJECT" && ddev describe -j 2>/dev/null | node -e '
      let s = "";
      process.stdin.on("data", (d) => (s += d)).on("end", () => {
        try {
          const j = JSON.parse(s.slice(s.indexOf("{")));
          const r = j.raw || j;
          process.stdout.write(String(r.primary_url || (r.urls && r.urls[0]) || ""));
        } catch {}
      });' || true)"
  fi
  if [ -z "$url" ]; then
    local f
    for f in "$PROJECT"/config/sites/*/config.yaml "$PROJECT"/typo3conf/sites/*/config.yaml; do
      [ -f "$f" ] || continue
      url="$(sed -n -E "s/^base:[[:space:]]*['\"]?(https?:\/\/[^'\"[:space:]]+).*/\1/p" "$f" | head -n 1)"
      [ -n "$url" ] && break
    done
  fi
  printf '%s' "${url%/}"
}

if [ -z "$(env_get QA_BASE_URL)" ]; then
  # Prefer the project's own URL. An inherited QA_BASE_URL is only a fallback,
  # so switching projects in the same shell cannot reuse another project's URL.
  URL="$(detect_url)"
  if [ -z "$URL" ] && [ -n "${QA_BASE_URL:-}" ]; then
    URL="${QA_BASE_URL%/}"
  fi
  if [ -z "$URL" ] && [ "$SUB" != "setup" ]; then
    log "SETUP_REQUIRED: could not detect the site URL."
    log "Tell the user, then run: scripts/qa.sh setup   (opens a setup page in the browser)"
    log "Without a browser use: scripts/qa.sh setup --cli   or flags, e.g. scripts/qa.sh setup --url https://example.ddev.site"
    exit 4
  fi
  env_set QA_BASE_URL "$URL"
elif [ -n "${QA_BASE_URL:-}" ] && [ "${QA_BASE_URL%/}" != "$(env_get QA_BASE_URL)" ]; then
  log "Using QA_BASE_URL=$(env_get QA_BASE_URL) from $ENV_FILE. Edit that file to change it."
fi

env_set QA_PROJECT_DIR "$PROJECT"
CLASSIC=0
if is_classic_project "$PROJECT"; then CLASSIC=1; fi
SAVED_CLI="$(env_get QA_TYPO3_CLI)"
if [ -n "$SAVED_CLI" ] && grep -q '^QA_MODE=' "$ENV_FILE" 2>/dev/null; then
  : # CLI chosen in setup: keep it.
elif [ "$CLASSIC" = "1" ]; then
  if [ "$DDEV" = "1" ]; then
    env_set QA_TYPO3_CLI "ddev exec typo3/sysext/core/bin/typo3"
  else
    env_set QA_TYPO3_CLI "php typo3/sysext/core/bin/typo3"
  fi
  env_set QA_INSTALL_TYPE classic
elif [ "$DDEV" = "1" ]; then
  env_set QA_TYPO3_CLI "ddev exec vendor/bin/typo3"
elif [ -x "$PROJECT/vendor/bin/typo3" ]; then
  env_set QA_TYPO3_CLI "vendor/bin/typo3"
elif [ -z "$SAVED_CLI" ]; then
  env_set QA_TYPO3_CLI ""
fi

# The runner reads only this project's env file. Drop inherited project settings
# so another project's shell environment cannot leak in.
unset QA_BE_USER QA_BE_PASSWORD QA_EDITOR_USER QA_EDITOR_PASSWORD QA_BASE_URL QA_TYPO3_CLI QA_PARENT_PID QA_SITE || true
export QA_ENV_FILE="$ENV_FILE"
export QA_OUTPUT_DIR="${QA_OUTPUT_DIR:-$STATE/qa-reports}"
export QA_PROJECT_DIR="$PROJECT"

run_agent() {
  (cd "$AGENT_HOME" && node "$AGENT_HOME/node_modules/tsx/dist/cli.mjs" "$AGENT_HOME/runner/cli.ts" "$@")
}
# tsx layout differs by version; fall back to the bin wrapper.
if [ ! -f "$AGENT_HOME/node_modules/tsx/dist/cli.mjs" ]; then
  run_agent() {
    (cd "$AGENT_HOME" && "$AGENT_HOME/node_modules/.bin/tsx" "$AGENT_HOME/runner/cli.ts" "$@")
  }
fi

if [ "$SUB" = "ui" ]; then
  cd "$PROJECT"
  shift
  run_agent ui --project "$PROJECT" "$@"
  exit $?
fi

if [ "$SUB" = "setup" ]; then
  cd "$PROJECT"
  shift
  run_agent setup --project "$PROJECT" "$@"
  exit $?
fi

# ---------------------------------------------------------------------------
# 4. QA backend user
# ---------------------------------------------------------------------------
case "$SUB" in
  doctor|discover|test|run|cleanup|retest)
    if [ "$SUB" != "doctor" ] || [ -n "$(env_get QA_BASE_URL)" ]; then
      DOC_LOG="$(mktemp)"
      set +e
      run_agent doctor >"$DOC_LOG" 2>&1
      DOC_STATUS=$?
      set -e
      if grep -q "can log in" "$DOC_LOG"; then
        :
      elif grep -Eqi "cannot log in|login" "$DOC_LOG"; then
        log "Backend login failed. Creating the QA backend user qa_bot if needed ..."
        set +e
        run_agent doctor --create-user >"$DOC_LOG" 2>&1
        CREATE_STATUS=$?
        set -e
        if ! grep -q "can log in" "$DOC_LOG" && grep -q "already exists" "$DOC_LOG"; then
          # Only a user created earlier by qa:user can be reset.
          set +e
          run_agent doctor --create-user --reset-password >"$DOC_LOG" 2>&1
          set -e
        fi
        if ! grep -q "can log in" "$DOC_LOG"; then
          sed 's/^/[qa.sh] /' "$DOC_LOG" >&2
          rm -f "$DOC_LOG"
          die "Could not log in to the TYPO3 backend."
        fi
      elif [ "$DOC_STATUS" != "0" ]; then
        sed 's/^/[qa.sh] /' "$DOC_LOG" >&2
      fi
      if [ "$SUB" = "doctor" ]; then
        cat "$DOC_LOG"
        rm -f "$DOC_LOG"
        exit 0
      fi
      rm -f "$DOC_LOG"
    fi
    ;;
esac

log "Project: $PROJECT"
log "Site: $(env_get QA_BASE_URL)"
cd "$PROJECT"
exec node "$AGENT_HOME/node_modules/tsx/dist/cli.mjs" "$AGENT_HOME/runner/cli.ts" "$@"
