#!/usr/bin/env bash
# One command before a meeting (Step 30): start the demo, the website and the public link, then print the link.
#   bash scripts/start-meeting.sh
# - The demo runner and the website are started only if they aren't already running.
# - The website listens on 127.0.0.1 only; the public reaches it ONLY through the Microsoft dev tunnel "gorget-demo"
#   (anonymous visitors: no login, a one-time Microsoft warning page). Gorget, the runner and the chains stay private.
# - The tunnel's 30-day expiry is renewed on every start, so the link stays the same.
# Ctrl+C stops what this script started (the tunnel, and the demo/website if this script started them).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TUNNEL=gorget-demo

# devtunnel: on PATH after a new shell, otherwise where winget installed it.
DT="$(command -v devtunnel || true)"
if [ -z "$DT" ]; then
  DT="$(ls "${LOCALAPPDATA:-$HOME/AppData/Local}"/Microsoft/WinGet/Packages/Microsoft.devtunnel_*/devtunnel.exe 2>/dev/null | head -1 || true)"
fi
[ -n "$DT" ] || { echo "devtunnel is not installed: winget install Microsoft.devtunnel"; exit 1; }

# The sign-in lasts several days. If it expired, say how to renew it (never print the account).
if ! "$DT" user show 2>/dev/null | grep -q "^Logged in"; then
  echo "The dev tunnel sign-in has expired. Run:  \"$DT\" user login -d   (enter the code it shows), then run this script again."
  exit 1
fi

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

if listening 8810; then echo "Demo runner already running."; else
  echo "Starting the demo runner (public Gorget may take a few seconds; ~20 min only on a first-ever start)..."
  bash "$ROOT/scripts/start-demo.sh" > "$ROOT/acceptance/data-runner/meeting-runner.log" 2>&1 & pids+=($!)
fi
if listening 3000; then echo "Website already running."; else
  echo "Building and starting the website (127.0.0.1 only)..."
  WEB_HOST=127.0.0.1 bash "$ROOT/scripts/start-web.sh" > "$ROOT/acceptance/data-runner/meeting-web.log" 2>&1 & pids+=($!)
fi

for i in $(seq 1 180); do listening 8810 && listening 3000 && break; sleep 2; done
listening 8810 && listening 3000 || { echo "The demo or the website did not start; see acceptance/data-runner/meeting-*.log"; exit 1; }

"$DT" update "$TUNNEL" --expiration 30d > /dev/null
echo "Opening the public link..."
"$DT" host "$TUNNEL" > "$ROOT/acceptance/data-runner/meeting-tunnel.log" 2>&1 & pids+=($!)
for i in $(seq 1 30); do grep -q "Ready to accept" "$ROOT/acceptance/data-runner/meeting-tunnel.log" 2>/dev/null && break; sleep 1; done
URL="$(grep -o 'https://[a-z0-9]*-3000\.[a-z0-9]*\.devtunnels\.ms' "$ROOT/acceptance/data-runner/meeting-tunnel.log" | head -1 || true)"
[ -n "$URL" ] || { echo "The tunnel did not come up; see acceptance/data-runner/meeting-tunnel.log"; exit 1; }

# Readiness through the public link (also proves the tunnel works end to end).
READY="$(curl -s -m 30 -H 'X-Tunnel-Skip-AntiPhishing-Page: true' "$URL/api/ready" || true)"
echo
echo "  Treasury walkthrough: $URL/treasury"
echo "  AI-agent walkthrough: $URL/agents"
echo "  Technical demo (all scenarios): $URL/"
echo
case "$READY" in
  *'"ready":true'*'"publicChain":true'*) echo "  Ready: private chain copy and public Base Sepolia both OK." ;;
  *'"ready":true'*) echo "  Ready on the private chain copy. Public Base Sepolia not ready yet (public cards fall back or wait); check again in a few minutes." ;;
  *) echo "  NOT ready yet: $URL/api/ready" ;;
esac
echo "  Visitors click 'Continue' once on Microsoft's warning page. Keep this window open; Ctrl+C closes the link."
wait
