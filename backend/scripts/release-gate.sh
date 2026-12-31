#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0
need() { if [[ -z "${!1:-}" ]]; then echo "BLOCKED: $1 is not set"; fail=1; fi; }
need DATABASE_URL
need DIRECT_URL
need AUTH_DATABASE_URL
need PLATFORM_DATABASE_URL
need PLATFORM_JWT_SECRET
need JWT_SECRET
if [[ "${NODE_ENV:-}" != production ]]; then echo 'BLOCKED: NODE_ENV must be production for release gate'; fail=1; fi
if [[ "${ENABLE_PUBLIC_REGISTRATION:-false}" == true ]]; then echo 'BLOCKED: public registration must be explicitly reviewed before production'; fail=1; fi
if [[ -z "${LEGACY_CUTOVER_APPROVED:-}" || "${LEGACY_CUTOVER_APPROVED}" != 'I_HAVE_VERIFIED_PARITY_AND_ROLLBACK' ]]; then
  echo 'BLOCKED: legacy API retirement requires verified endpoint parity, browser workflow evidence, data reconciliation and rollback approval.'; fail=1
fi
if [[ "$fail" -ne 0 ]]; then exit 2; fi
bash scripts/production-readiness.sh
npm run db:readiness
npm run prisma:validate
npm run test:all
npm run build:clean
npm run endpoint:parity-audit
