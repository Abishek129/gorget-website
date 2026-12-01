#!/usr/bin/env bash
# Start the Gorget demo runner (what the website talks to) on http://127.0.0.1:8810.
#   Public cards run on the deployed demo on PUBLIC Base Sepolia (test money only); local-fork cards on a private fork.
#   RUNNER_PUBLIC=local bash scripts/start-demo.sh   → public cards on a free local stand-in instead.
# Ctrl+C stops everything.
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
(cd "$ROOT/gorget-rs" && cargo build --release --quiet)
export GORGET_PUBLIC_TESTNET="${GORGET_PUBLIC_TESTNET:-yes}"
cd "$ROOT/acceptance"
exec node --import tsx runner/main.ts
