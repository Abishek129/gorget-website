#!/usr/bin/env bash
# Build and start the Gorget marketing site on http://localhost:3001. Static: no keys, no backend needed.
set -euo pipefail
cd "$(dirname "$0")/../site"
npx next build
exec npx next start -p 3001
