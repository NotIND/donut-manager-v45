#!/usr/bin/env bash
set -euo pipefail
S=${1:?slot}
[[ $S =~ ^[1-5]$ ]] || exit 1
EXPECTED=$(stat -Lc '%d:%i' "/run/netns/dmvpn$S")
HOST=$(stat -Lc '%d:%i' /proc/1/ns/net)
[[ $EXPECTED != "$HOST" ]] || exit 1
install -d -o root -g root -m 0755 /run/dmvpn-worker-check
umask 077
tmp=$(mktemp "/run/dmvpn-worker-check/.${S}.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
printf '%s\n' "$EXPECTED" > "$tmp"
chmod 644 "$tmp"
mv -fT -- "$tmp" "/run/dmvpn-worker-check/$S"
