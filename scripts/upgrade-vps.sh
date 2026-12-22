#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ $# == 0 ]]; then exec python3 scripts/vps.py upgrade; fi
if [[ $# == 1 && $1 == --check-only ]]; then exec python3 scripts/vps.py check; fi
echo 'Usage: bash scripts/upgrade-vps.sh [--check-only]' >&2
exit 2
