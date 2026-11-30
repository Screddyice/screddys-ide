#!/usr/bin/env bash
# Pin a known-good Grok CLI into $T3CODE_HOME/tools/grok-pinned so a fresh install
# can reproduce the IDE's working Grok sign-in. Grok 2.x (the "unified" agent-host
# channel) advertises only a "Sign in with Cursor" method and rejects the IDE's
# cached_token auth. This script never downloads a binary; pass one you already have.
set -euo pipefail

VERSION="${GROK_PIN_VERSION:-1.0.96}"
HOME_DIR="${T3CODE_HOME:-${HOME}/.screddys-ide}"
FROM=""
FROM_CURRENT=0
UPDATE_SETTINGS=0

usage() {
  cat <<EOF
Usage: scripts/pin-grok-cli.sh --from <path-to-grok-binary> [options]
       scripts/pin-grok-cli.sh --from-current [options]

Copy a Grok CLI of version ${VERSION} to \$T3CODE_HOME/tools/grok-pinned and write
pin.json. The running app honors that pin when Settings → Grok → Binary path is
empty or "grok" and T3CODE_HOME is set (the desktop service already sets it).

The binary is not in this repository. Get 1.0.96 from a machine that still has
it (or from a backup) before Grok auto-updates to 2.x.

Options:
  --from PATH         Executable to pin (must report version ${VERSION})
  --from-current      Use "\$(command -v grok)" if that binary is ${VERSION}
  --version VER       Version to require (default: ${VERSION})
  --home DIR          Screddy home (default: \$T3CODE_HOME or ~/.screddys-ide)
  --update-settings   Set providerInstances.grok.config.binaryPath in
                      DIR/userdata/settings.json to the pinned path
  -h, --help          Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="${2:-}"; shift 2 ;;
    --from-current) FROM_CURRENT=1; shift ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --home) HOME_DIR="${2:-}"; shift 2 ;;
    --update-settings) UPDATE_SETTINGS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$FROM" && "$FROM_CURRENT" -eq 0 ]]; then
  usage >&2
  exit 2
fi
if [[ -n "$FROM" && "$FROM_CURRENT" -eq 1 ]]; then
  echo "use only one of --from or --from-current" >&2
  exit 2
fi
if [[ "$FROM_CURRENT" -eq 1 ]]; then
  FROM="$(command -v grok || true)"
  if [[ -z "$FROM" ]]; then
    echo "grok is not on PATH" >&2
    exit 1
  fi
fi
if [[ ! -x "$FROM" ]]; then
  echo "not an executable: $FROM" >&2
  exit 1
fi

reported="$("$FROM" --version 2>&1 | head -n 1 || true)"
if ! grep -Fq "$VERSION" <<<"$reported"; then
  echo "expected Grok CLI $VERSION, but $FROM reported:" >&2
  echo "  $reported" >&2
  echo "refusing to pin a different version (Grok 2.x breaks cached-token sign-in)." >&2
  exit 1
fi
if grep -Eq 'agent-host|^grok 2\.' <<<"$reported" && ! grep -Fq "$VERSION" <<<"$reported"; then
  echo "refusing to pin $reported" >&2
  exit 1
fi
# 2.0.5 still prints "public 1.0.96"; reject the unified/agent-host channel.
if grep -Eq '\[unified\]|agent-host' <<<"$reported"; then
  echo "refusing to pin a unified/agent-host build:" >&2
  echo "  $reported" >&2
  echo "use a 1.0.96 stable binary, not the auto-updated 2.x wrapper." >&2
  exit 1
fi

pin_dir="$HOME_DIR/tools/grok-pinned"
dest="$pin_dir/grok-$VERSION"
mkdir -p "$pin_dir"
cp "$FROM" "$dest"
chmod 755 "$dest"
ln -sfn "grok-$VERSION" "$pin_dir/current"
cat > "$pin_dir/pin.json" <<EOF
{
  "version": "$VERSION",
  "binary": "grok-$VERSION"
}
EOF
chmod 644 "$pin_dir/pin.json"

echo "pinned $VERSION to $dest"
echo "pin.json written; the app uses this when T3CODE_HOME=$HOME_DIR and Binary path is unset or grok."

if [[ "$UPDATE_SETTINGS" -eq 1 ]]; then
  settings="$HOME_DIR/userdata/settings.json"
  if [[ ! -f "$settings" ]]; then
    echo "no settings file at $settings; skip --update-settings" >&2
    exit 0
  fi
  if ! command -v python3 >/dev/null; then
    echo "python3 is required for --update-settings" >&2
    exit 1
  fi
  python3 - "$settings" "$dest" <<'PY'
import json, sys
path, binary = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    data = json.load(f)
instances = data.setdefault("providerInstances", {})
grok = instances.setdefault("grok", {"driver": "grok", "enabled": True, "config": {}})
config = grok.setdefault("config", {})
config["binaryPath"] = binary
grok["driver"] = grok.get("driver") or "grok"
with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
print(f"set providerInstances.grok.config.binaryPath to {binary}")
PY
fi
