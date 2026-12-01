#!/usr/bin/env bash
# Start a local fork of Base Sepolia, deploy the test token, Safe and guard (owners sign for real), and run
# the Gorget server on http://127.0.0.1:8787. LOCAL ONLY. Ctrl+C stops everything.
#   Default backend: Rust (gorget-rs/target/release/gorget). GORGET_SERVER=ts → TypeScript reference.
set -euo pipefail
export PATH="$PATH:$HOME/.foundry/bin"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ "${GORGET_SERVER:-rust}" != "ts" ]; then
  (cd "$ROOT/gorget-rs" && cargo build --release --quiet)
fi
cd "$ROOT/acceptance"
exec node --import tsx dev/local.ts
