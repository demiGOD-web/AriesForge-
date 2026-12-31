#!/usr/bin/env bash
set -euo pipefail
fail=0
require_var() { local name="$1"; if [[ -z "${!name:-}" ]]; then echo "MISSING: $name"; fail=1; else echo "OK: $name is set"; fi; }
require_var DATABASE_URL
require_var DIRECT_URL
require_var AUTH_DATABASE_URL
require_var PLATFORM_DATABASE_URL
require_var PLATFORM_JWT_SECRET
require_var JWT_SECRET
require_var APP_PUBLIC_URL
require_var PASSWORD_RESET_DELIVERY_URL
require_var PASSWORD_RESET_DELIVERY_SECRET
if [[ "${NODE_ENV:-}" != production ]]; then echo 'WARNING: NODE_ENV is not production'; fi
if [[ "${ENABLE_PUBLIC_REGISTRATION:-false}" == true ]]; then echo 'WARNING: public registration is enabled'; fi
jwt="${JWT_SECRET:-}"
if [[ ${#jwt} -lt 32 ]]; then echo 'FAIL: JWT_SECRET must be at least 32 characters'; fail=1; fi
if printf '%s' "$jwt" | grep -Eiq 'replace|change[_-]?me|changeit|example|placeholder|your[_-]?secret|secret[_-]?here|todo'; then echo 'FAIL: JWT_SECRET looks like a placeholder'; fail=1; fi
if [[ -n "$jwt" && $(printf '%s' "$jwt" | fold -w1 | sort -u | wc -l) -lt 10 ]]; then echo 'FAIL: JWT_SECRET has too little variety'; fail=1; fi
if [[ "${DATABASE_URL:-}" == *service_role* || "${AUTH_DATABASE_URL:-}" == *service_role* ]]; then echo 'FAIL: Supabase service_role credentials must not be used by application runtime'; fail=1; fi
pjwt="${PLATFORM_JWT_SECRET:-}"
if [[ -n "$pjwt" ]]; then
  if [[ ${#pjwt} -lt 32 ]]; then echo 'FAIL: PLATFORM_JWT_SECRET must be at least 32 characters'; fail=1; fi
  if printf '%s' "$pjwt" | grep -Eiq 'replace|change[_-]?me|changeit|example|placeholder|your[_-]?secret|secret[_-]?here|todo'; then echo 'FAIL: PLATFORM_JWT_SECRET looks like a placeholder'; fail=1; fi
  if [[ "$pjwt" == "$jwt" ]]; then echo 'FAIL: PLATFORM_JWT_SECRET must differ from JWT_SECRET'; fail=1; fi
fi
if [[ -n "${PLATFORM_DATABASE_URL:-}" && ( "${PLATFORM_DATABASE_URL}" == "${DATABASE_URL:-}" || "${PLATFORM_DATABASE_URL}" == "${AUTH_DATABASE_URL:-}" ) ]]; then echo 'FAIL: PLATFORM_DATABASE_URL must be a dedicated credential, different from DATABASE_URL and AUTH_DATABASE_URL'; fail=1; fi
if [[ -n "${ANTHROPIC_API_KEY:-}" ]] && printf '%s' "${ANTHROPIC_API_KEY}" | grep -Eiq 'replace|change[_-]?me|example|placeholder|your[_-]?key|todo'; then echo 'FAIL: ANTHROPIC_API_KEY looks like a placeholder (leave it empty to disable the assistant)'; fail=1; fi
if [[ "${PLATFORM_DATABASE_URL:-}" == *service_role* ]]; then echo 'FAIL: Supabase service_role credentials must not be used by the platform module'; fail=1; fi
if (( fail )); then echo 'Production readiness checks failed.'; exit 1; fi
echo 'Environment-level checks passed. This does not verify PostgreSQL grants, RLS, migrations, SMTP delivery or deployment.'
