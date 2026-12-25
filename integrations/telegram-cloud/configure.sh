#!/bin/bash
# Invoked only by the interactive Mac pairing tool over SSH. No secrets in arguments.
set -euo pipefail
umask 077
cd /opt/screddy-telegram
state=/var/lib/screddy-telegram
cred=/etc/credstore.encrypted/screddy-telegram
exec 9>/run/screddy-telegram-setup.lock
flock -n 9 || { echo "Pairing already in progress."; exit 1; }
if systemctl is-active --quiet screddy-telegram.service || test -e "$cred" || test -e "$state/state.json"; then
  echo "An existing pairing was found. No change made."
  exit 1
fi
read -r -s token
read -r -s nonce
install -d -o screddy -g screddy -m 0700 "$state"
temporary=$(mktemp /etc/credstore.encrypted/.screddy-telegram.XXXXXX)
# A pairing without its credential would block every retry, so drop unfinished state.
trap 'rm -f "$temporary"; if [ ! -e "$cred" ]; then rm -f "$state/state.json"; fi' EXIT
# Pin the recipient before making credentials available to the service.
printf '%s\n%s\n' "$token" "$nonce" | runuser -u screddy -- /usr/bin/node integrations/telegram-cloud/service.mjs pair
printf '%s' "$token" | systemd-creds encrypt --with-key=host --name=screddy-telegram - - > "$temporary"
unset token nonce
mv "$temporary" "$cred"
systemctl enable --now --quiet screddy-telegram.service
trap - EXIT
rm -f "$temporary"
for attempt in {1..25}; do
  if systemctl is-active --quiet screddy-telegram.service && runuser -u screddy -- /usr/bin/node -e 'process.exit(require("/var/lib/screddy-telegram/state.json").welcomed===true?0:1)'; then
    echo "READY"
    exit 0
  fi
  sleep 1
done
echo "Paired. Telegram delivery has not been confirmed yet. Check the service status."
exit 1
