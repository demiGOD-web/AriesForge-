#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
echo 'NestJS controller routes:'
grep -RhoE "@(Get|Post|Patch|Put|Delete)\([^)]*\)" "$root/backend/src" | sort -u
echo
echo 'Legacy/frontend API references (review manually against controller routes):'
grep -RInE "fetch\([^\n]*(/api/|api/)" "$root/frontend" --include='*.js' --include='*.html' | head -250 || true
echo
echo 'This is an inventory, not proof of endpoint parity. Verify auth, payloads, status codes and workflows before retiring the legacy API.'
