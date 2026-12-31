# AriesForge Frontend Migration — Stage 3 Implementation

**Date:** 31 December 2026

## Scope implemented

- Added a dedicated Stock Count Review page at `/stock-counts` and exposed it in the application navigation.
- Connected pending synced desktop/mobile counts to `GET /api/sync/counts/pending`.
- Added variance presentation (counted quantity, server quantity at count time, difference, valuation, finance approval requirement and post-count movement warning).
- Added approve, send-for-recount and reject actions using the existing audited NestJS endpoints. Approval explicitly confirms before posting the variance; recount requires a note; rejection confirms and does not change stock.
- Added count sheet listing, progress and missing-item visibility, overdue indication, creation and closure through `/api/sync/sheets`.
- Added auditor spot-check visibility through `/api/sync/counts/spot-checks`. Spot checks remain read-only and never post stock.
- Added the current user's submitted count history through `/api/sync/counts/mine`.
- Kept permission enforcement in the backend. The page tolerates endpoints returning 403 for roles without review or sheet-creation rights, rather than treating every endpoint as universally available.

## Important backend contract correction

The Stage 2 report stated that count-sheet HTTP APIs were not exposed. That statement was incorrect. The supplied backend already contains `SyncSheetsController` and `SyncSheetsService` with list, overview, options, create and close endpoints, plus the count-review and spot-check endpoints. Stage 3 consumes these existing APIs; no new backend routes or schema changes were needed.

## Constraints preserved

- A count sheet tracks progress only. It does not itself post stock. Count data still arrives from synced devices.
- Every synced count is reviewed individually. Approval posts only the difference calculated against stock at count time, preserving later movements.
- Server-side role, location, finance-limit, age, lot and variant checks remain authoritative.
- Auditor spot checks are read-only.

## Not included in this pass

- Owner/admin UI for assigning job roles and warehouse locations (`/api/sync/access`).
- Owner/admin UI for count tolerance and finance limits (`/api/sync/policy`).
- New desktop/mobile count-entry screens. This page reviews counts already synced by those clients.
- Automated React component tests.

## Validation

- TypeScript/TSX transpile syntax checks passed for the changed TypeScript files.
- Full `npm run build` could not be run because required packages are not present in the local npm cache and the registry is unreachable (`npm ci --offline` failed with `ENOTCACHED`).
- No backend files or database schema were changed.

## Files changed

- `web/src/pages/CountReviewPage.tsx` (new)
- `web/src/api/endpoints.ts`
- `web/src/types/api.ts`
- `web/src/App.tsx`
- `web/src/components/Layout.tsx`
- `web/src/styles/app.css`
- `docs/FRONTEND_MIGRATION_STAGE_3_IMPLEMENTATION.md`
