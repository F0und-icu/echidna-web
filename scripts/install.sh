#!/usr/bin/env bash
set -euo pipefail

installer=$(mktemp "${TMPDIR:-/tmp}/echidna-install.XXXXXX")
trap 'rm -f -- "$installer"' EXIT
curl -fsSL https://raw.githubusercontent.com/F0und-icu/echidna-agent/main/scripts/install-workbench.sh -o "$installer"
bash "$installer" "$@"
