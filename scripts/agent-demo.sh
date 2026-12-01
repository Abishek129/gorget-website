#!/usr/bin/env bash
# AI-agent demo against the running local stack (start it first with: bash scripts/start-local.sh).
#   bash scripts/agent-demo.sh honest | injected-payto | forged-quote
set -euo pipefail
cd "$(dirname "$0")/../acceptance"
exec node --import tsx dev/agent-demo.ts "${1:-honest}"
