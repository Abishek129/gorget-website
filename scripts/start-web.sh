#!/usr/bin/env bash
# Build and start the Gorget demo website on http://localhost:3000.
# It needs the demo runner running (bash scripts/start-demo.sh in another terminal). Ctrl+C stops it.
set -euo pipefail
cd "$(dirname "$0")/../web"
npx next build
exec npx next start -p 3000
