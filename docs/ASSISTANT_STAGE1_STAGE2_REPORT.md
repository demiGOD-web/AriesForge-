# AriesForge customer assistant — Stage 1 and Stage 2 completion report

## Implemented

### Stage 1: Foundation and help

- Kept the customer assistant separate from the platform-owner assistant; both share `backend/src/common/ai/anthropic.client.ts`.
- Kept tenant and user identity sourced from the verified JWT principal. All tenant database work runs through `TenantPrismaService`.
- Retained the tenant monthly usage ledger, atomic monthly message reservation, edition defaults (Lite 0, Standard 300, Full 1500), per-tenant override, platform switch, owner switch, and audit rows containing counts/tokens only.
- Expanded the curated help file to 29 role-filtered entries and added tests for roles, steps, uniqueness and actual frontend screen labels.
- Added platform-console company controls and mock-server support for the platform switch and monthly allowance override.
- Added an OWNER switch to the main app Settings screen as well as the assistant panel.
- Added first-use privacy acknowledgement, friendly disabled-state messages, a Settings link for owners, sessionStorage history, retry restoration, and clearing of assistant history/acknowledgement on sign-out.
- Added scripted demo mode with clearly labelled fictional sales, invoice, stock and supplier examples, plus a preview of the owner-off state.
- Added a per-user (default 12/minute) and per-company (60/minute) guard in addition to the global/IP throttler.

### Stage 2: Read-only business data

Added `backend/src/assistant/tools/registry.ts` with six role-gated tools:

- `get_sales_summary`
- `list_invoices`
- `get_low_stock`
- `get_stock_item`
- `list_suppliers_due`
- `get_branch_overview`

Every tool has a strict schema (`additionalProperties: false`), a hand-written validator, an allow-list of roles and a second role check at execution. No tool accepts a tenant id. Each query runs inside the tenant transaction for the verified JWT tenant and includes an explicit tenant predicate. Outputs are bounded, contain references, minimise personal data, and are wrapped as untrusted data. No Stage 2 tool writes business records.

The assistant frontend now renders reference chips and navigates to the related app module. It also dispatches `ariesforge:assistant-reference-open` with the reference type/id. A guaranteed direct drawer link is still limited by the existing separation between the browser-local legacy record store and the NestJS API record store.

## Tests and checks run

- Backend: `node --test test/*.test.cjs` — **96 passed, 0 failed** (includes role gating, strict input validation, no tenant-id tool inputs, mocked tenant-A/tenant-B isolation, all six tool behaviours, and rate-limit tests).
- Frontend: `node scripts/run-tests.js` — **192 passed, 0 failed**.
- Frontend build integrity: `python3 build.py --check` — passed.
- Frontend syntax/CSP: `node scripts/check-syntax.js index.html` — passed; strict CSP passed; 202 unescaped interpolation warnings, lower than the 203 baseline.
- Browser E2E script added: `frontend/tools/assistant-e2e.py`, covering 412px and desktop, light/dark, privacy acknowledgement, scripted demo, owner-off Settings toggle, composer position, no horizontal scroll, CSP console checks and logout cleanup.

## Not verified in this environment

- Browser E2E execution is blocked by the browser environment's local-navigation policy (`ERR_BLOCKED_BY_ADMINISTRATOR`) even though Playwright and system Chromium are present.
- `npm run build` cannot run because Nest CLI dependencies are not installed. `npm ci` timed out; partial `node_modules` were removed afterward.
- Prisma CLI validation/generation did not complete; `npx --no-install prisma validate` timed out.
- No live PostgreSQL migration, RLS policy execution or real cross-tenant penetration test was run. The tenant-A/tenant-B isolation tests are mocked/source-level tests, not a database security proof.
- No real Anthropic API call was made.

## Known operational limitations

1. The per-user/per-company rate buckets are process-local. They enforce limits in a single API process but are not shared across replicas. Use a shared limiter before horizontal scaling.
2. The Product model has no reorder threshold, so `get_low_stock` reports zero/negative stock accurately; it cannot infer positive stock below a reorder point.
3. Reference chips navigate to relevant modules and emit a record-open event, but a guaranteed direct record drawer requires the frontend's legacy browser-local store to be unified with the NestJS API.
4. The existing database runtime/bootstrap role separation and RLS rehearsal remain deployment gates. Do not apply the RLS template until that model is resolved and tested.

## Stage boundary

Stage 1 and Stage 2 implementation work is complete. Their automated source-level and mocked behavioural checks pass. Browser E2E, Nest build, Prisma validation and live PostgreSQL/RLS verification remain blocked as listed above, so this report does **not** certify production readiness. Stage 3 deterministic finance review has not started. Stage 4 proposals have not started and remain gated on explicit owner approval of the action list.
