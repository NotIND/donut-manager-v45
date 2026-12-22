#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ $(id -u) != 0 ]] || { echo 'Run as your normal VPS user, not root.'; exit 1; }
[[ $PWD == "$HOME/donut-manager" ]] || { echo 'This installer expects ~/donut-manager.'; exit 1; }
[[ $PWD =~ ^/[a-zA-Z0-9_./-]+$ && $USER =~ ^[a-zA-Z0-9_-]+$ ]] || { echo 'Unsupported path or user name'; exit 1; }
PORT=${PORT:-3000}; PUBLIC_IP=${PUBLIC_IP:-}
[[ $PORT =~ ^[0-9]{1,5}$ ]] && ((10#$PORT>=1024 && 10#$PORT<=65535)) || { echo 'Use port 1024–65535.'; exit 1; }
[[ $PUBLIC_IP =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { echo 'Set PUBLIC_IP to your VPS IPv4.'; exit 1; }
for o in ${PUBLIC_IP//./ }; do ((10#$o<=255)) || exit 1; done
sudo tee /etc/systemd/system/donut-manager.service >/dev/null <<UNIT
[Unit]
Description=Donut Manager
Wants=network-online.target
After=network-online.target
[Service]
Type=simple
User=$USER
WorkingDirectory=$PWD
Environment=PORT=$PORT
Environment=PUBLIC_IP=$PUBLIC_IP
ExecStart=/bin/bash $PWD/start.sh --public
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now donut-manager
sudo systemctl status donut-manager --no-pager
