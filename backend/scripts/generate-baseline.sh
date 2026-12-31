#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BASELINE_DIR="prisma/migrations/0000_baseline"
BASELINE_FILE="$BASELINE_DIR/migration.sql"
TMP_FILE="$(mktemp)"
trap 'rm -f "$TMP_FILE"' EXIT

if [[ -e "$BASELINE_FILE" ]]; then
  echo "Refusing to overwrite existing baseline migration: $BASELINE_FILE" >&2
  exit 1
fi

# Guard: the baseline must be the ONLY migration that creates tables/enums. Any other
# migration that does would collide with it ("relation already exists").
shopt -s nullglob
for f in prisma/migrations/*/migration.sql; do
  [[ "$f" == "$BASELINE_FILE" ]] && continue
  if grep -qiE '^[[:space:]]*CREATE[[:space:]]+(TABLE|TYPE)' "$f"; then
    echo "Refusing: $f creates tables/enums and would collide with the baseline." >&2
    echo "Move it to prisma/docs/superseded-by-baseline/ (see prisma/migrations/README.md)." >&2
    exit 1
  fi
done
if ! command -v npx >/dev/null 2>&1; then
  echo "Node.js/npm are required. Install backend dependencies first." >&2
  exit 1
fi
if [[ ! -f prisma/schema.prisma ]]; then
  echo "Missing prisma/schema.prisma" >&2
  exit 1
fi

# The baseline is generated from the schema, never hand-written or inferred.
npx prisma validate --schema prisma/schema.prisma
npx prisma migrate diff \
  --from-empty \
  --to-schema-datamodel prisma/schema.prisma \
  --script > "$TMP_FILE"

if [[ ! -s "$TMP_FILE" ]]; then
  echo "Generated baseline is empty; refusing to write it." >&2
  exit 1
fi
if ! grep -q 'CREATE TABLE' "$TMP_FILE" || ! grep -q 'CREATE TYPE' "$TMP_FILE"; then
  echo "Generated SQL does not contain expected tables and enums; refusing to write it." >&2
  exit 1
fi

mkdir -p "$BASELINE_DIR"
install -m 0644 "$TMP_FILE" "$BASELINE_FILE"
echo "Generated $BASELINE_FILE. Review it and rehearse against an empty disposable PostgreSQL database before deployment."
