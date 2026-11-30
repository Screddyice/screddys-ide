#!/usr/bin/env bash
# Install the Keychain helpers into $T3CODE_HOME/bin and point the IDE
# service at SUDO_ASKPASS. Passwords are not accepted as arguments.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
IDE_HOME="${T3CODE_HOME:-$HOME/.screddys-ide}"
BIN="$IDE_HOME/bin"
mkdir -p "$BIN" "$IDE_HOME/logs"

install -m 700 "$HERE/screddy_secret.py" "$BIN/screddy_secret.py"

cat > "$BIN/screddy-secret" <<'WRAP'
#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
exec /usr/bin/python3 "$HERE/screddy_secret.py" "$@"
WRAP
cat > "$BIN/screddy-askpass" <<'WRAP'
#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
exec /usr/bin/python3 "$HERE/screddy_secret.py" askpass
WRAP
chmod 700 "$BIN/screddy-secret" "$BIN/screddy-askpass"

cat > "$IDE_HOME/secret-env.sh" <<EOF
# Written by integrations/mac-secrets/install.sh. No secrets in this file.
export SUDO_ASKPASS="$BIN/screddy-askpass"
export PATH="$BIN:\$PATH"
EOF
chmod 644 "$IDE_HOME/secret-env.sh"

SERVICE_ENV="$BIN/screddy-service-env"
MARKER="# mac-secrets SUDO_ASKPASS"
if [ -f "$SERVICE_ENV" ] && ! grep -q "$MARKER" "$SERVICE_ENV"; then
  cp -p "$SERVICE_ENV" "$SERVICE_ENV.bak-before-mac-secrets"
  python3 - "$SERVICE_ENV" "$MARKER" "$IDE_HOME/secret-env.sh" <<'PY'
import sys
from pathlib import Path
path = Path(sys.argv[1])
marker = sys.argv[2]
secret_env = sys.argv[3]
text = path.read_text()
needle = 'export T3CODE_HOME="$1"; shift'
insert = needle + "\n  " + marker + "\n  [ -f \"" + secret_env + "\" ] && . \"" + secret_env + "\""
if needle in text:
    path.write_text(text.replace(needle, insert, 1))
    print("patched", path)
else:
    print("screddy-service-env did not have the expected export line; left unchanged", file=sys.stderr)
PY
fi

echo "Installed helpers in $BIN"
echo "Set a password with: $BIN/screddy-secret put admin-password"
echo "                   (or 1password-password). The value is read from a hidden prompt or stdin."
echo "IDE agents should use sudo -A for commands that truly need administrator access."
