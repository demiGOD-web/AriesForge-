#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0
for name in DATABASE_URL DIRECT_URL; do
  if ! printenv "$name" >/dev/null 2>&1 || [[ -z "${!name}" ]]; then
    echo "MISSING: $name"; fail=1
  else
    echo "PRESENT: $name (value hidden)"
  fi
done

if [[ ! -d prisma/migrations/0000_baseline ]] || [[ ! -s prisma/migrations/0000_baseline/migration.sql ]]; then
  echo "MISSING: generated prisma/migrations/0000_baseline/migration.sql"
  fail=1
else
  echo "PRESENT: baseline SQL"
fi

shopt -s nullglob
for f in prisma/migrations/*/migration.sql; do
  [[ "$f" == "prisma/migrations/0000_baseline/migration.sql" ]] && continue
  if grep -qiE '^[[:space:]]*CREATE[[:space:]]+(TABLE|TYPE)' "$f"; then
    echo "CONFLICT: $f creates tables/enums and would collide with the baseline"; fail=1
  fi
done

if [[ "$fail" -ne 0 ]]; then
  echo "Database readiness: BLOCKED. This script does not connect to or modify a database." >&2
  exit 1
fi

echo "Configuration artifacts present. This is not proof of database connectivity, schema validity, or migration success."
