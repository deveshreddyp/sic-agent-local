#!/usr/bin/env bash
# Local mock escrows only. Use Git Bash on Windows.
set -euo pipefail
cd "$(dirname "$0")"
export SIC_SOURCE="${SIC_SOURCE:-$PWD/../sic-escrow}"
if ! git -C "$SIC_SOURCE" cat-file -e 834b12def092c0008672f57defca35391e0a1e04^{commit} 2>/dev/null; then
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  export SIC_SOURCE="$scratch/upstream"
  git clone --quiet --no-checkout https://github.com/siccfo/sic-escrow.git "$SIC_SOURCE"
fi
if command -v cygpath >/dev/null; then export SIC_SOURCE="$(cygpath -m "$SIC_SOURCE")"; fi
npm ci --ignore-scripts --no-audit --no-fund
npm test
node demo.mjs
node demo.mjs --local
if [[ "${1:-}" == "--llm" ]]; then
  npm ci --prefix llm --ignore-scripts --no-audit --no-fund
  if [[ ! -f llm/qwen.gguf ]]; then
    curl --fail --silent --show-error --location --retry 2 --proto '=https' \
      'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf' \
      --output llm/qwen.gguf.tmp
    mv llm/qwen.gguf.tmp llm/qwen.gguf
  fi
  node demo.mjs --local --llm
fi
