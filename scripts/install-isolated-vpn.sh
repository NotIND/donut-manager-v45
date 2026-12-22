#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ $(id -u) != 0 && $PWD == "$HOME/donut-manager" ]] || { echo 'Run as the normal VPS user in ~/donut-manager.'; exit 1; }
[[ $PWD =~ ^/[a-zA-Z0-9_./-]+$ && $USER =~ ^[a-zA-Z0-9_-]+$ ]] || exit 1
[[ $# -eq 0 ]] || { echo 'Usage: bash scripts/install-isolated-vpn.sh (configure server and VPN profiles in dashboard)'; exit 1; }
[[ -x .runtime/node/bin/node ]] || { echo 'Existing Node runtime missing; install the base manager first.'; exit 1; }
# Upgrade only while existing isolated networks are stopped; leave host VPN untouched.
for i in {1..5}; do
 for kind in worker openvpn net; do
  if systemctl is-active --quiet "dmvpn-$kind@$i.service"; then echo 'Disconnect existing isolated VPN slots before setup.'; exit 1; fi
 done
done
# Discover the VPS physical default gateway (not the VPN's split default route).
read -r DEV GATE < <(ip -j -4 route show default | python3 -c 'import json,sys; r=next((x for x in json.load(sys.stdin) if x.get("gateway") and not x.get("dev","").startswith(("tun","tap","wg"))),None); assert r,"No physical default gateway detected";print(r["dev"],r["gateway"])')
[[ $DEV =~ ^[a-zA-Z0-9_.:-]+$ && $GATE =~ ^[0-9.]+$ ]] || exit 1
sudo install -d -m 0755 /etc/donut-vpn /usr/local/libexec/donut-vpn
sudo install -m 0755 scripts/vpn/namespace.sh /usr/local/libexec/donut-vpn/namespace.sh
sudo install -m 0755 scripts/vpn/prepare.py /usr/local/libexec/donut-vpn/prepare.py
printf '%s %s\n' "$DEV" "$GATE" | sudo tee /etc/donut-vpn/underlay >/dev/null
sudo install -m 0755 scripts/vpn/check-namespace.sh /usr/local/libexec/donut-vpn/check-namespace.sh
sudo install -m 0755 scripts/vpn/admin.py /usr/local/libexec/donut-vpn/admin.py
# Do not overwrite an existing administrator-approved endpoint.
if ! sudo test -f /etc/donut-vpn/owned-server.json; then
 printf '{}\n' | sudo tee /etc/donut-vpn/owned-server.json >/dev/null
fi
sudo chmod 644 /etc/donut-vpn/{underlay,owned-server.json}
for i in {1..5}; do sudo install -d -m 0700 "/etc/donut-vpn/slot$i"; done
sudo tee /etc/systemd/system/dmvpn-net@.service >/dev/null <<'UNIT'
[Unit]
Description=Donut owned-server isolated network %i
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/libexec/donut-vpn/namespace.sh start %i
ExecStop=/usr/local/libexec/donut-vpn/namespace.sh stop %i
UNIT
sudo tee /etc/systemd/system/dmvpn-openvpn@.service >/dev/null <<'UNIT'
[Unit]
Description=Donut owned-server OpenVPN tunnel %i
BindsTo=dmvpn-net@%i.service
After=dmvpn-net@%i.service
StartLimitIntervalSec=120
StartLimitBurst=5
[Service]
Type=simple
WorkingDirectory=/run/donut-vpn/slot%i
ExecStart=/usr/sbin/ip netns exec dmvpn%i /usr/sbin/openvpn --config client.conf --auth-retry none
Restart=always
RestartSec=15
UMask=0077
UNIT
sudo tee /etc/systemd/system/dmvpn-worker@.service >/dev/null <<UNIT
[Unit]
Description=Donut owned-server VPN worker %i
BindsTo=dmvpn-net@%i.service
Wants=dmvpn-openvpn@%i.service
After=dmvpn-net@%i.service dmvpn-openvpn@%i.service
PartOf=donut-manager.service
[Service]
Type=simple
User=$USER
WorkingDirectory=$PWD
NetworkNamespacePath=/run/netns/dmvpn%i
BindReadOnlyPaths=/etc/netns/dmvpn%i/resolv.conf:/etc/resolv.conf /etc/netns/dmvpn%i/hosts:/etc/hosts
ExecStartPre=+/usr/local/libexec/donut-vpn/check-namespace.sh %i
ExecStart=$PWD/.runtime/node/bin/node $PWD/src/vpn-worker.js %i
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
[Install]
WantedBy=multi-user.target
UNIT
sudo tee /etc/systemd/system/donut-vpn-admin.socket >/dev/null <<UNIT
[Unit]
Description=Donut Manager local VPN administration socket
[Socket]
ListenStream=/run/donut-vpn-admin.sock
SocketUser=$USER
SocketMode=0600
Accept=yes
MaxConnections=4
[Install]
WantedBy=sockets.target
UNIT
sudo tee /etc/systemd/system/donut-vpn-admin@.service >/dev/null <<'UNIT'
[Unit]
Description=Donut Manager restricted VPN administration request
[Service]
Type=simple
ExecStart=/usr/bin/python3 -E -s /usr/local/libexec/donut-vpn/admin.py
StandardInput=socket
StandardOutput=socket
StandardError=journal
UMask=0077
NoNewPrivileges=yes
RuntimeMaxSec=30
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now donut-vpn-admin.socket
printf 'Dashboard VPN administration ready. Configure your own server and upload VPN profiles in the dashboard.\n'
