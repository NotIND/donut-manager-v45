#!/usr/bin/env bash
# Remove this project's services and data without resetting the host firewall.
set -euo pipefail
[[ $(id -u) != 0 && ${1:-} == --purge ]] || { echo 'Run as the normal VPS user: bash scripts/uninstall-vps.sh --purge'; exit 1; }
cd "$HOME"
shopt -s nullglob
# Only explicitly project-named directories in the user's home.
paths=()
for p in "$HOME/donut-manager" "$HOME"/donut-manager-v[0-9]* "$HOME"/donut-manager-old-* "$HOME"/donut-v[0-9]*-backup-* "$HOME"/donut-backup-* "$HOME"/donut-dashboard-backup-* "$HOME/vpn-staging"; do
 [[ -d $p && ! -L $p ]] && paths+=("$p")
done
printf 'This permanently deletes Donut Manager account data, auth caches, VPN profiles, dashboard passwords, backups and project directories listed below.\n'
printf '  %s\n' "${paths[@]}" /etc/donut-vpn /usr/local/libexec/donut-vpn /run/donut-vpn /run/dmvpn-worker-check
printf 'The separate proton-always service, system OpenVPN package, SSH keys and unrelated firewall rules will not be removed.\n'
read -rp 'Type DELETE DONUT to continue: ' confirm
[[ $confirm == 'DELETE DONUT' ]] || { echo 'Cancelled.'; exit 1; }
exists(){ systemctl cat "$1" >/dev/null 2>&1; }
if exists donut-vpn-admin.socket; then sudo systemctl disable --now donut-vpn-admin.socket; fi
# Wait for accepted admin requests to stop before tearing down networking.
while read -r unit _; do [[ -z $unit ]] || sudo systemctl stop "$unit"; done < <(systemctl list-units --all --plain --no-legend 'donut-vpn-admin@*.service')
if exists donut-manager.service; then sudo systemctl disable --now donut-manager.service; fi
for i in {1..5}; do
 if exists "dmvpn-worker@$i.service"; then sudo systemctl disable --now "dmvpn-worker@$i.service"; fi
 for kind in openvpn net; do if exists "dmvpn-$kind@$i.service"; then sudo systemctl stop "dmvpn-$kind@$i.service"; fi; done
 # Owned marker prevents touching a coincidentally named unrelated namespace.
 if sudo test -e "/run/donut-vpn/slot$i/owned"; then
   sudo test -x /usr/local/libexec/donut-vpn/namespace.sh
   sudo /usr/local/libexec/donut-vpn/namespace.sh stop "$i"
 fi
 # If the previous teardown did not succeed, stop rather than delete the ownership information.
 if sudo ip netns list | grep -qE "^dmvpn$i( |$)"; then echo "dmvpn$i still exists; inspect it before purging."; exit 1; fi
 sudo rm -rf -- "/etc/netns/dmvpn$i"
done
# Remove only the manager's old named process, never the whole PM2 installation.
if command -v pm2 >/dev/null 2>&1; then pm2 delete donut-manager >/dev/null 2>&1 || true; pm2 save >/dev/null 2>&1 || true; fi
sudo rm -f -- /etc/systemd/system/donut-manager.service /etc/systemd/system/donut-vpn-admin.socket /etc/systemd/system/donut-vpn-admin@.service /etc/systemd/system/dmvpn-worker@.service /etc/systemd/system/dmvpn-openvpn@.service /etc/systemd/system/dmvpn-net@.service /etc/sysctl.d/90-donut-vpn.conf
sudo rm -rf -- /etc/systemd/system/donut-manager.service.d /etc/systemd/system/dmvpn-worker@.service.d /etc/donut-vpn /usr/local/libexec/donut-vpn /run/donut-vpn /run/dmvpn-worker-check
sudo rm -f -- /run/donut-vpn-admin.sock
sudo systemctl daemon-reload
if ((${#paths[@]})); then sudo rm -rf -- "${paths[@]}"; fi
# These exact patch filenames were used by older releases.
rm -f -- "$HOME/Donut_Manager_2.7_Dashboard_Update.py" "$HOME/Donut_Manager_2.7_VPN_Slots_Update.py" "$HOME/Donut_Manager_2.7_VPN_Capacity_Update.py" "$HOME/Donut_Manager_2.4_Stop_Fix.py"
echo 'Donut Manager purge complete. Shared packages, live IPv4 forwarding, system journals, remote GitHub repositories and separate host VPN were left untouched.'
