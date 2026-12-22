#!/usr/bin/env bash
# Fresh Ubuntu VPS installation. Run as the normal sudo-enabled SSH user.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ $(id -u) != 0 && $PWD == "$HOME/donut-manager" ]] || { echo 'Clone into ~/donut-manager and run as your normal sudo-enabled user.'; exit 1; }
[[ -f /etc/os-release ]] && . /etc/os-release
[[ ${ID:-} == ubuntu || ${ID:-} == debian ]] || { echo 'Ubuntu/Debian with systemd required.'; exit 1; }
if systemctl cat donut-manager.service >/dev/null 2>&1; then echo 'An existing service was found. Back it up or uninstall it first.'; exit 1; fi
sudo apt-get update
sudo apt-get install -y git curl ca-certificates openssl xz-utils coreutils gnupg openvpn iproute2 iptables python3 build-essential cmake
PORT=${PORT:-3000}; PUBLIC_IP=${PUBLIC_IP:-}
# AWS metadata returns the actual instance address, not host VPN egress.
if [[ -z $PUBLIC_IP ]]; then
 token=$(curl --noproxy '*' -fsS --connect-timeout 2 --max-time 4 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token 2>/dev/null || true)
 if [[ -n $token ]]; then PUBLIC_IP=$(curl --noproxy '*' -fsS --connect-timeout 2 --max-time 4 -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || true); fi
fi
if [[ -z $PUBLIC_IP ]]; then read -rp 'Enter the VPS public IPv4 (not VPN exit IP): ' PUBLIC_IP; fi
python3 - "$PUBLIC_IP" "$PORT" <<'PY'
import ipaddress,sys
assert ipaddress.IPv4Address(sys.argv[1]).is_global, 'A public VPS IPv4 is required'
assert 1024 <= int(sys.argv[2]) <= 65535, 'Invalid dashboard port'
PY
if [[ -n $(ss -H -lnt "sport = :$PORT") ]]; then echo "Port $PORT is occupied. Stop the old dashboard or choose PORT=..."; exit 1; fi
export PUBLIC_IP PORT DONUT_RAKNET_BACKEND=raknet-native
DONUT_REQUIRE_LOCAL_NODE=1 bash start.sh --install-only
if [[ ${DONUT_SKIP_BEDROCK:-0} != 1 ]]; then
 "$PWD/.runtime/node/bin/node" scripts/check-bedrock.js
fi
"$PWD/.runtime/node/bin/node" scripts/check-java-menu.js
# Required for this dedicated VPS's isolated networking; leave existing firewall rules intact.
if [[ $(sysctl -n net.ipv4.ip_forward) != 1 ]]; then
 sudo sysctl -w net.ipv4.ip_forward=1
fi
printf 'net.ipv4.ip_forward=1\n' | sudo tee /etc/sysctl.d/90-donut-vpn.conf >/dev/null
bash scripts/install-isolated-vpn.sh
bash scripts/systemd-install.sh
# Wait for actual HTTPS listener, not just systemd's process state.
for i in {1..30}; do
 if curl -ksS --connect-timeout 2 --max-time 3 -o /dev/null "https://127.0.0.1:$PORT/"; then
  sudo systemctl is-active donut-vpn-admin.socket donut-manager
  printf '\nDashboard: https://%s:%s\nUsername: admin\nPassword file: %s/data/dashboard-password\n' "$PUBLIC_IP" "$PORT" "$PWD"
  openssl x509 -in data/tls-cert.pem -noout -fingerprint -sha256
  echo 'Restrict inbound dashboard TCP access to your own IP in your cloud firewall.'; exit 0
 fi
 sleep 2
done
sudo journalctl -u donut-manager -n 30 --no-pager
exit 1
