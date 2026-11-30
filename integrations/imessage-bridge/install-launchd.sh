#!/usr/bin/env bash
# Render the iMessage bridge launchd plist so it runs bridge.mjs from a checkout
# of main. Prints the plist, or writes it with --write. Never loads or unloads a
# running agent; do that yourself after you have reviewed the file.
set -euo pipefail

CHECKOUT=""
SCREDDY_HOME="${T3CODE_HOME:-${HOME}/.screddys-ide}"
NODE_BIN="${NODE_BIN:-/opt/homebrew/bin/node}"
WRITE=""
ALLOW_DETACHED=0

usage() {
  cat <<EOF
Usage: integrations/imessage-bridge/install-launchd.sh --checkout <repo> [options]

The launchd agent must run the bridge from a checkout of main, not from a
feature worktree, so texts pick up merged code only.

Options:
  --checkout DIR     Path to a Screddy's IDE git checkout (required)
  --home DIR         Screddy home for logs (default: \$T3CODE_HOME or ~/.screddys-ide)
  --node PATH        Node binary (default: /opt/homebrew/bin/node)
  --write PATH       Write the plist to PATH (for example
                     ~/Library/LaunchAgents/com.screddy.imessage-bridge.plist)
  --allow-detached   Allow a detached checkout whose SHA matches origin/main
  -h, --help         Show this help

This script does not run launchctl. After writing the plist, review it, then
load it yourself. If the agent is already running, leave it alone until you
are ready to restart it.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --checkout) CHECKOUT="${2:-}"; shift 2 ;;
    --home) SCREDDY_HOME="${2:-}"; shift 2 ;;
    --node) NODE_BIN="${2:-}"; shift 2 ;;
    --write) WRITE="${2:-}"; shift 2 ;;
    --allow-detached) ALLOW_DETACHED=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$CHECKOUT" ]]; then
  usage >&2
  exit 2
fi
CHECKOUT="$(cd "$CHECKOUT" && pwd)"
if [[ ! -d "$CHECKOUT/.git" && ! -f "$CHECKOUT/.git" ]]; then
  echo "not a git checkout: $CHECKOUT" >&2
  exit 1
fi
if [[ ! -f "$CHECKOUT/integrations/imessage-bridge/bridge.mjs" ]]; then
  echo "bridge.mjs not found under $CHECKOUT" >&2
  exit 1
fi
if [[ ! -x "$NODE_BIN" ]]; then
  echo "node is not executable: $NODE_BIN" >&2
  exit 1
fi

branch="$(git -C "$CHECKOUT" rev-parse --abbrev-ref HEAD)"
sha="$(git -C "$CHECKOUT" rev-parse HEAD)"
if [[ "$branch" != "main" ]]; then
  origin_main="$(git -C "$CHECKOUT" rev-parse origin/main 2>/dev/null || true)"
  if [[ "$ALLOW_DETACHED" -eq 1 && "$branch" == "HEAD" && -n "$origin_main" && "$sha" == "$origin_main" ]]; then
    echo "checkout is detached at origin/main ($sha)" >&2
  else
    echo "checkout must be on main (or detached at origin/main with --allow-detached)." >&2
    echo "this checkout is $branch at $sha" >&2
    echo "a feature worktree will serve unmerged code to texts." >&2
    exit 1
  fi
fi

template="$(dirname "$0")/com.screddy.imessage-bridge.plist.example"
if [[ ! -f "$template" ]]; then
  echo "missing template: $template" >&2
  exit 1
fi

render() {
  sed \
    -e "s|/opt/homebrew/bin/node|${NODE_BIN}|g" \
    -e "s|__SCREDDY_IDE_CHECKOUT__|${CHECKOUT}|g" \
    -e "s|__SCREDDY_HOME__|${SCREDDY_HOME}|g" \
    "$template"
}

if [[ -n "$WRITE" ]]; then
  mkdir -p "$(dirname "$WRITE")"
  render > "$WRITE"
  echo "wrote $WRITE"
  echo "not loaded. Review the file, then: launchctl bootstrap gui/\$(id -u) $WRITE"
else
  render
fi
