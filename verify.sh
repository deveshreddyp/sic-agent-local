#!/usr/bin/env bash
# Explicit local-only verification for a Linux x64 CI runner.
set -euo pipefail
cd "$(dirname "$0")"
export SIC_SOURCE="${SIC_SOURCE:-$PWD/../sic-escrow}"
if ! git -C "$SIC_SOURCE" cat-file -e 834b12def092c0008672f57defca35391e0a1e04^{commit} 2>/dev/null; then
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  export SIC_SOURCE="$scratch/upstream"
  git clone --quiet --no-checkout https://github.com/siccfo/sic-escrow.git "$SIC_SOURCE"
fi
npm ci --ignore-scripts --no-audit --no-fund
npm test
node demo.mjs
node demo.mjs --local
