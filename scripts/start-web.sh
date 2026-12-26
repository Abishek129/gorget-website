#!/usr/bin/env bash
# Build and start the Gorget demo website on http://localhost:3000.
# It needs the demo runner running (bash scripts/start-demo.sh in another terminal). Ctrl+C stops it.
# Listens on 127.0.0.1 only (Step 30): not reachable from the local network; the public link goes through the
# dev tunnel (scripts/start-meeting.sh). WEB_HOST=0.0.0.0 to open it to the local network on purpose.
set -euo pipefail
cd "$(dirname "$0")/../web"
npx next build
exec npx next start -H "${WEB_HOST:-127.0.0.1}" -p 3000
