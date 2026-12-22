#!/usr/bin/env bash
set -euo pipefail
# Manual preflight: verifies public addresses of all five already connected slots.
# No configurations, firewall rules, or credentials are changed.
if [[ $(id -u) == 0 ]]; then elevate=(); else elevate=(sudo); fi
failed=0
declare -A seen
for i in 1 2 3 4 5; do
 if ! out=$("${elevate[@]}" ip netns exec "dmvpn$i" curl -fsS -4 --interface tun0 --connect-timeout 6 --max-time 12 https://api.ipify.org); then
  echo "VPN $i: unavailable or could not verify exit IP"; failed=1; continue
 fi
 if ! python3 -c 'import ipaddress,sys; a=ipaddress.IPv4Address(sys.argv[1]); assert a.is_global and not a.is_multicast' "$out" 2>/dev/null; then
  echo "VPN $i: invalid public IPv4 response"; failed=1; continue
 fi
 printf 'VPN %s: %s\n' "$i" "$out"
 if [[ -v 'seen[$out]' ]]; then printf 'Duplicate exit IP with VPN %s\n' "${seen[$out]}"; failed=1; else seen[$out]=$i; fi
done
if ((failed)); then echo 'Not verified: do not rely on five independent public exit IPs.'; exit 1; fi
echo 'Five distinct public IPv4 addresses verified at this moment.'
