#!/usr/bin/env bash
set -euo pipefail
ACTION=${1:?start or stop}; S=${2:?slot}; [[ $S =~ ^[1-5]$ ]] || exit 2
NS=dmvpn$S; H=dmv${S}h; N=dmv${S}n; NET=10.245.$S.0/30; GW=10.245.$S.1; ADDR=10.245.$S.2; TABLE=$((28400+S)); F=DMVPN${S}F; M=DMVPN${S}N; STATE=/run/donut-vpn/slot$S
IP=/usr/sbin/ip; IPT=/usr/sbin/iptables
cleanup(){
 [[ -e $STATE/owned ]] || return 0
 while $IPT -w -C FORWARD -i "$H" -j "$F" 2>/dev/null; do $IPT -w -D FORWARD -i "$H" -j "$F"; done
 while $IPT -w -C FORWARD -o "$H" -j "$F" 2>/dev/null; do $IPT -w -D FORWARD -o "$H" -j "$F"; done
 while $IPT -w -t nat -C POSTROUTING -s "$NET" -j "$M" 2>/dev/null; do $IPT -w -t nat -D POSTROUTING -s "$NET" -j "$M"; done
 $IPT -w -F "$F" 2>/dev/null || true; $IPT -w -X "$F" 2>/dev/null || true
 $IPT -w -t nat -F "$M" 2>/dev/null || true; $IPT -w -t nat -X "$M" 2>/dev/null || true
 $IP rule del priority "$TABLE" from "$NET" table "$TABLE" 2>/dev/null || true
 $IP route flush table "$TABLE" 2>/dev/null || true
 $IP netns del "$NS" 2>/dev/null || true; $IP link del "$H" 2>/dev/null || true
 rm -rf -- "$STATE"
}
if [[ $ACTION == stop ]]; then cleanup; exit 0; fi
[[ $ACTION == start ]] || exit 2
if [[ -e $STATE/owned ]]; then cleanup; fi
# Refuse to overwrite unrelated interfaces, chains or policy tables.
if $IP netns list | grep -qE "^$NS( |$)" || $IP link show "$H" >/dev/null 2>&1 || $IP rule show | grep -q "^$TABLE:" || [[ -n $($IP route show table "$TABLE" 2>/dev/null || true) ]] || $IPT -w -S "$F" >/dev/null 2>&1 || $IPT -w -t nat -S "$M" >/dev/null 2>&1; then echo 'Namespace resource conflict; inspect the existing configuration first.' >&2; exit 1; fi
[[ $(sysctl -n net.ipv4.ip_forward) == 1 ]] || { echo 'Host IPv4 forwarding is disabled; see setup guide.' >&2; exit 1; }
# Root-owned file chosen at install; avoid inheriting the host's VPN default route.
read -r DEV GATE < /etc/donut-vpn/underlay
[[ $DEV =~ ^[a-zA-Z0-9_.:-]+$ && $GATE =~ ^[0-9.]+$ ]] || exit 1
$IP link show "$DEV" >/dev/null
umask 077; mkdir -p "$STATE"; touch "$STATE/owned"
trap 'cleanup' ERR
/usr/bin/python3 /usr/local/libexec/donut-vpn/prepare.py "$S"
# Read the administrator-approved, DNS-pinned public addresses.
python3 - "$STATE" <<'PYCODE'
import json,ipaddress,pathlib,re,sys
state=pathlib.Path(sys.argv[1]);d=json.loads(pathlib.Path('/etc/donut-vpn/owned-server.json').read_text())
targets=[];hosts=['127.0.0.1 localhost'];seen=set()
for k,p in [('java','tcp'),('bedrock','udp')]:
 e=d[k];host=e['host'];port=e['port'];assert type(port)==int and 1<=port<=65535
 addresses=e.get('addresses',[host]);assert isinstance(addresses,list) and 1<=len(addresses)<=16
 assert re.fullmatch(r'[A-Za-z0-9.-]{1,253}',host)
 for a in addresses:
  a=ipaddress.IPv4Address(a);assert a.is_global and not a.is_multicast and not a.is_reserved
  targets.append(f'{a} {port} {p}')
  line=f'{a} {host} {host.rstrip(".")}'
  if line not in seen:hosts.append(line);seen.add(line)
(state/'targets').write_text('\n'.join(targets)+'\n')
(state/'hosts').write_text('\n'.join(hosts)+'\n')
PYCODE
$IP netns add "$NS"; $IP link add "$H" type veth peer name "$N"; $IP link set "$N" netns "$NS"
$IP addr add "$GW/30" dev "$H"; $IP link set "$H" up
$IP -n "$NS" link set lo up; $IP -n "$NS" addr add "$ADDR/30" dev "$N"; $IP -n "$NS" link set "$N" up; $IP -n "$NS" route add default via "$GW" dev "$N"
$IP netns exec "$NS" sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1
$IP route add default via "$GATE" dev "$DEV" onlink table "$TABLE"; $IP rule add priority "$TABLE" from "$NET" table "$TABLE"
# Namespace firewall: a bot UID can only send game/auth/DNS traffic through tun0.
ni(){ $IP netns exec "$NS" "$IPT" -w "$@"; }
ni -P INPUT DROP; ni -P OUTPUT DROP; ni -P FORWARD DROP
ni -A INPUT -i lo -j ACCEPT; ni -A OUTPUT -o lo -j ACCEPT
ni -A INPUT -i tun0 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
ni -A OUTPUT -o tun0 -p tcp --dport 443 -j ACCEPT
for P in udp tcp; do ni -A OUTPUT -o tun0 -d 1.1.1.1 -p "$P" --dport 53 -j ACCEPT; done
while read -r A PORT P; do ni -A OUTPUT -o tun0 -d "$A" -p "$P" --dport "$PORT" -j ACCEPT; done < "$STATE/targets"
$IPT -w -N "$F"; $IPT -w -t nat -N "$M"
$IPT -w -I FORWARD 1 -i "$H" -j "$F"; $IPT -w -I FORWARD 1 -o "$H" -j "$F"; $IPT -w -t nat -I POSTROUTING 1 -s "$NET" -j "$M"
while read -r A PORT P; do
 ni -A OUTPUT -o "$N" -d "$A" -p "$P" --dport "$PORT" -m owner --uid-owner 0 -j ACCEPT
 ni -A INPUT -i "$N" -s "$A" -p "$P" --sport "$PORT" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
 $IPT -w -A "$F" -i "$H" -o "$DEV" -s "$ADDR" -d "$A" -p "$P" --dport "$PORT" -j ACCEPT
 $IPT -w -A "$F" -i "$DEV" -o "$H" -d "$ADDR" -s "$A" -p "$P" --sport "$PORT" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
 $IPT -w -t nat -A "$M" -o "$DEV" -s "$ADDR" -d "$A" -p "$P" --dport "$PORT" -j MASQUERADE
done < "$STATE/endpoints"
$IPT -w -A "$F" -j DROP
mkdir -p "/etc/netns/$NS"; printf 'nameserver 1.1.1.1\noptions timeout:2 attempts:2\n' > "/etc/netns/$NS/resolv.conf"; chmod 644 "/etc/netns/$NS/resolv.conf"
install -m 0644 "$STATE/hosts" "/etc/netns/$NS/hosts"
trap - ERR
