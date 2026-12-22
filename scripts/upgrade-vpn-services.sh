#!/usr/bin/env bash
# Apply only the 4.3 privileged VPN service changes; do not replace credentials.
set -Eeuo pipefail
umask 077
SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
[[ $(id -u) == 0 ]] || { echo 'Run with administrator sudo permission: sudo bash scripts/upgrade-vpn-services.sh' >&2; exit 1; }
lib=/usr/local/libexec/donut-vpn
unit=/etc/systemd/system/dmvpn-openvpn@.service
folder=/etc/systemd/system/dmvpn-openvpn@.service.d
conf=$folder/43-recovery.conf
[[ -f $unit && -f $lib/admin.py && -f $lib/prepare.py ]] || { echo 'Existing isolated VPN setup required.' >&2; exit 1; }
grep -Fxq 'ExecStart=/usr/sbin/ip netns exec dmvpn%i /usr/sbin/openvpn --config client.conf' "$unit" || grep -Fxq 'ExecStart=/usr/sbin/ip netns exec dmvpn%i /usr/sbin/openvpn --config client.conf --auth-retry none' "$unit" || { echo 'Unexpected OpenVPN unit; no changes made.' >&2; exit 1; }
# Validate source syntax before modifying root-owned files.
python3 - "$SOURCE" <<'PY'
import pathlib,sys
for name in ('admin.py','prepare.py'):
 p=pathlib.Path(sys.argv[1])/'scripts/vpn'/name
 compile(p.read_text(),str(p),'exec')
PY
backup=$(mktemp -d /var/backups/donut-vpn43-XXXXXX)
cp -a "$lib/admin.py" "$lib/prepare.py" "$backup/"
if [[ -f $conf ]]; then cp -a "$conf" "$backup/43-recovery.conf"; fi
rollback(){
 rc=$?; trap - ERR; set +e
 cp -a "$backup/admin.py" "$backup/prepare.py" "$lib/"
 if [[ -f $backup/43-recovery.conf ]]; then cp -a "$backup/43-recovery.conf" "$conf"; else rm -f "$conf"; fi
 systemctl daemon-reload
 echo "VPN update failed; restored files from $backup" >&2; exit "$rc"
}
trap rollback ERR
install -d -m 0755 "$folder"
install -m 0755 "$SOURCE/scripts/vpn/admin.py" "$lib/admin.py"
install -m 0755 "$SOURCE/scripts/vpn/prepare.py" "$lib/prepare.py"
cat > "$conf" <<'UNIT'
[Unit]
StartLimitIntervalSec=120
StartLimitBurst=5
[Service]
Restart=always
RestartSec=15
ExecStart=
ExecStart=/usr/sbin/ip netns exec dmvpn%i /usr/sbin/openvpn --config client.conf --auth-retry none
UNIT
chmod 0644 "$conf"
systemctl daemon-reload
trap - ERR
printf 'VPN service recovery installed. Backup: %s\nNo active tunnels restarted. Connect failed slots from the dashboard; new OpenVPN processes use the new policy.\n' "$backup"
