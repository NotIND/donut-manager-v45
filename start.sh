#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
ROOT=$PWD
umask 077
PUBLIC=${DASHBOARD_PUBLIC:-0}; PORT=${PORT:-3000}; INSTALL_ONLY=0
for arg in "$@"; do case "$arg" in --public) PUBLIC=1;; --local) PUBLIC=0;; --install-only) INSTALL_ONLY=1;; *) echo "Unknown argument: $arg" >&2; exit 1;; esac; done
if [[ -x "$ROOT/.runtime/node/bin/node" ]]; then export PATH="$ROOT/.runtime/node/bin:$PATH"; fi
if [[ ${DONUT_REQUIRE_LOCAL_NODE:-0} == 1 && ! -x "$ROOT/.runtime/node/bin/node" ]] || ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0]>=24?0:1)' || ! command -v npm >/dev/null; then
  if [[ -n ${TERMUX_VERSION:-} || ${PREFIX:-} == *com.termux* ]]; then
    pkg install -y nodejs-lts git
  elif [[ $(uname -s) == Linux ]]; then
    case $(uname -m) in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) echo 'Install Node 24+ manually for this CPU.'; exit 1;; esac
    mkdir -p .runtime
    tmp=$(mktemp -d); trap 'rm -rf -- "$tmp"' EXIT
    base=https://nodejs.org/dist/latest-v24.x
    curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    line=$(awk -v a="$arch" '$2 ~ ("^node-v24[.][0-9]+[.][0-9]+-linux-" a "[.]tar[.]xz$") {print;exit}' "$tmp/SHASUMS256.txt")
    [[ -n $line ]] || { echo 'Node checksum unavailable'; exit 1; }
    read -r hash archive <<< "$line"
    curl -fsSL "$base/$archive" -o "$tmp/$archive"
    (cd "$tmp" && printf '%s  %s\n' "$hash" "$archive" | sha256sum -c -)
    mkdir -p "$tmp/node"; tar -xJf "$tmp/$archive" -C "$tmp/node" --strip-components=1
    rm -rf -- .runtime/node; mv "$tmp/node" .runtime/node; export PATH="$ROOT/.runtime/node/bin:$PATH"
    rm -rf -- "$tmp"; trap - EXIT
  else echo 'Install Node 24+ and Git first.'; exit 1; fi
fi
node -e 'if(+process.versions.node.split(".")[0]<24)throw Error("Node 24+ required")'
mkdir -p .runtime data
fingerprint=$(sha256sum package.json | awk '{print $1}')
if [[ ${FORCE_INSTALL:-0} == 1 || ! -f .runtime/deps.sha256 || $(cat .runtime/deps.sha256) != "$fingerprint" || ! -d node_modules/mineflayer || ! -d node_modules/prismarine-auth || ! -d node_modules/socks ]]; then
  export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=ssh://git@github.com/ GIT_CONFIG_KEY_1=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_1=git@github.com:
  npm install --no-audit --no-fund --allow-git=all
  printf '%s\n' "$fingerprint" > .runtime/deps.sha256
fi
node scripts/patch-protocol.js
if [[ ${DONUT_SKIP_BEDROCK:-0} != 1 ]]; then
  if ! node scripts/install-bedrock.js; then echo "Bedrock engine setup failed; Java dashboard remains available. Run node scripts/install-bedrock.js to retry." >&2; fi
fi
if (( INSTALL_ONLY )); then echo "Runtime dependencies prepared."; exit 0; fi
export DASHBOARD_PUBLIC=$PUBLIC PORT
if [[ $PUBLIC == 1 ]]; then
  if [[ -z ${PUBLIC_IP:-} ]]; then
    if [[ -t 0 ]]; then read -rp 'Enter the AWS-assigned public IPv4 (not VPN egress): ' PUBLIC_IP; else echo 'PUBLIC_IP is required for public mode.'; exit 1; fi
  fi
  export PUBLIC_IP
  node -e 'if(require("node:net").isIP(process.env.PUBLIC_IP)!==4)throw Error("Enter an IPv4 address")'
  if [[ ! -s data/tls-key.pem || ! -s data/tls-cert.pem ]] || ! openssl x509 -in data/tls-cert.pem -checkend 86400 -noout >/dev/null 2>&1 || ! openssl x509 -in data/tls-cert.pem -checkip "$PUBLIC_IP" -noout | grep -q 'does match'; then
    openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 -subj "/CN=$PUBLIC_IP" -addext "subjectAltName=IP:$PUBLIC_IP,IP:127.0.0.1,DNS:localhost" -keyout data/tls-key.pem -out data/tls-cert.pem
  fi
  chmod 600 data/tls-key.pem
  echo 'Verify TLS fingerprint through trusted SSH before entering credentials:'
  openssl x509 -in data/tls-cert.pem -noout -fingerprint -sha256
fi
exec node src/server.js
