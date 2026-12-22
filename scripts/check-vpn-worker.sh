#!/usr/bin/env bash
# No changes to network settings, account data, or running services.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
slot=${1:-}
[[ $slot =~ ^[1-5]$ && $# -eq 1 ]] || { echo 'Usage: sudo bash scripts/check-vpn-worker.sh SLOT (1-5)'; exit 2; }
[[ $(id -u) == 0 ]] || { echo 'Run this check with sudo.'; exit 2; }
unit="dmvpn-worker@$slot.service"
systemctl is-active --quiet "$unit" || { echo "$unit is not active"; exit 1; }
pid=$(systemctl show "$unit" -p MainPID --value)
user=$(systemctl show "$unit" -p User --value)
[[ $pid =~ ^[1-9][0-9]*$ && -n $user && $user != root && $(id -u "$user") != 0 ]] || { echo 'Invalid worker PID or user'; exit 1; }
[[ $(stat -Lc '%d:%i' "/proc/$pid/ns/net") == "$(stat -Lc '%d:%i' "/run/netns/dmvpn$slot")" ]] || { echo 'Worker namespace mismatch'; exit 1; }
[[ -x $PWD/.runtime/node/bin/node ]] || { echo 'Local Node runtime missing'; exit 1; }
echo "VPN $slot worker connectivity check (PID $pid)"
exec nsenter -t "$pid" -m -n -- runuser -u "$user" -- "$PWD/.runtime/node/bin/node" "$PWD/scripts/check-worker-network.js"
