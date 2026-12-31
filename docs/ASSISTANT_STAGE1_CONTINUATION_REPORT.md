# AriesForge customer assistant — Stage 1 to Stage 3 implementation report

## Delivery status

- **Stage 1 — Foundation and help:** implemented.
- **Stage 2 — Read-only business data:** implemented.
- **Stage 3 — Deterministic finance review:** implemented in code and covered by fixture-driven unit tests; production verification remains blocked by missing backend dependencies and database access.
- **Stage 4 — Proposals:** implemented after owner approval of the action list below (correcting-journal DRAFT proposals only; approval never posts). See "Stage 4 implementation update" at the end. Not production-verified.

## Stage 1 — foundation and help

- Extracted one shared Anthropic client into `backend/src/common/ai/`; the platform-owner assistant and tenant assistant use the shared provider client while retaining separate modules, authentication planes and databases.
- Added tenant assistant switches, monthly allowance override and `TenantAiUsage` to Prisma; included usage in the tenant RLS policy template.
- Added the tenant-facing `AssistantModule`, guarded status/chat endpoints, fail-closed gates, atomic monthly message reservation, six-round provider/tool loop, bounded tool output, provider timeout and tenant audit rows that record counts/tokens but never prompts or answers.
- Added 29 curated, role-filtered help entries and tests that validate the entries and their real frontend screen labels.
- Added platform-console company controls for enable/disable and allowance override, with change-only `TENANT_ASSISTANT_UPDATED` auditing. The company detail shows monthly messages and token counts. The separate platform assistant receives assistant enabled/used/limit counts only.
- Added the OWNER-only company switch to the main Settings screen and assistant panel.
- Added first-use privacy acknowledgement, role-aware suggestions, monthly usage display, typing state, retry restoration, bounded `sessionStorage` history, sign-out cleanup, safe inline Markdown rendering and scripted demo mode.
- Added process-local per-user (default 12/minute) and per-company (60/minute) rate buckets alongside the global/IP throttler. These buckets are per API process, not distributed.

## Stage 2 — read-only business data

The tenant data tool catalogue is `backend/src/assistant/tools/registry.ts`. Each tool has a closed JSON schema, a hand-written input validator, an explicit role allow-list and an executor-side role check. No tool accepts a tenant id. All database reads go through the tenant transaction callback created with `TenantPrismaService.run(principal.tenantId, ...)`, and each tenant-owned query also filters by that tenant id.

| Tool | Allowed roles | Data returned |
|---|---|---|
| `get_sales_summary` | OWNER, ADMIN, MANAGER, ACCOUNTANT | Invoice count and exact base-currency totals for a bounded date range, grouped by day/month/branch |
| `list_invoices` | OWNER, ADMIN, MANAGER, ACCOUNTANT | Bounded invoice list with status, dates, totals, customer and branch names; no customer contact details |
| `get_low_stock` | All tenant roles | Zero/negative stock calculated from all grouped stock movements |
| `get_stock_item` | All tenant roles | Product stock by warehouse and recent movements |
| `list_suppliers_due` | OWNER, ADMIN, ACCOUNTANT | Approved/part-paid supplier invoices due by the requested horizon; outstanding base value uses stored exchange rates |
| `get_branch_overview` | OWNER, ADMIN, MANAGER | Branch and warehouse counts, invoice count and active employee count; no employee salary or personal details |

Tool results are wrapped in an untrusted-data envelope, bounded, and accompanied by record references. The assistant has no write tools and cannot send messages or make payments. Tests cover STAFF denial, closed schemas/no tenant input, input validation, tenant query scoping and explicit company-A/company-B record isolation.

## Stage 3 — deterministic finance review

Implemented in `backend/src/assistant/finance/engine.ts` (pure calculations) and `backend/src/assistant/finance/repository.ts` (tenant-scoped data loading). Finance tools are exposed only to `OWNER`, `ADMIN` and `ACCOUNTANT`; `MANAGER` and `STAFF` cannot see them in the provider tool list and are denied again by the executor.

Eight tools are available:

- `run_finance_checks`
- `get_trial_balance`
- `get_balance_sheet`
- `get_income_statement`
- `compare_periods`
- `trace_account_balance`
- `trace_journal_entry`
- `list_reconciliation_gaps`

Money calculations use integer micros (`10^-6`) via `BigInt`, not binary floating-point sums. Trial balance, balance sheet and income statement totals are computed in the tenant base currency using stored base debit/credit values. Product-level sales comparisons apply the invoice's stored exchange rate to line totals. Trace tools include original currency, stored rate, base amounts, record references, and tenant-member poster names/audit timestamps where the schema provides them. Data queries are capped; exceeding a cap stops the review with a request to narrow the period rather than returning partial totals as complete.

### Check catalogue and deliberate coverage gaps

The catalogue contains 19 checks. The engine runs checks only where the current schema provides adequate evidence and returns the rest in `coverage.checksSkipped` with reasons.

Potentially runnable checks:

- `JE_UNBALANCED`
- `TB_NOT_ZERO`
- `BS_EQUATION` (only when prior-year revenue/expense balances are closed to zero; otherwise skipped)
- `JE_BACKDATED` (heuristic: transaction date more than 30 days before creation)
- `BANK_UNMATCHED` (only when bank transactions are imported; checks unmatched bank transactions and cash-account journals without a linked bank transaction)
- `DUPLICATE_INVOICE` (same customer/base amount within three days; a review signal, not proof)
- `DUPLICATE_PAYMENT` (same supplier/base amount within three days; a review signal, not proof)
- `INVOICE_NUMBER_GAP` (numeric suffix gaps; gaps can be legitimate)
- `NEGATIVE_STOCK` (on-hand quantity through the review end date)
- `OFF_HOURS_POSTINGS` (before 05:00 or at/after 23:00 in the branch time zone)
- `SELF_APPROVAL`
- `FX_JUMP` (more than 50% change between consecutive stored rates; heuristic only)

Always skipped until the data model is extended:

- `JE_IN_CLOSED_PERIOD`: no closed-period/period-lock model exists.
- `AR_CONTROL_MISMATCH` and `AP_CONTROL_MISMATCH`: no explicit control-account mapping exists.
- `INVENTORY_CONTROL_MISMATCH`: stock movements do not provide a complete historical valuation ledger and inventory control-account mapping.
- `TAX_MISMATCH`: invoices do not retain the tax code/rate applied when the invoice was created; current tax settings cannot prove the historical calculation.
- `MARGIN_OUTLIER`: `Product.costPrice` has no currency or effective-date field, so cross-currency comparison is unsafe.
- `ROUND_NUMBER_ENTRIES`: journals do not identify manual versus automated origin; treating all round numbers as manual would create false positives.

`BS_EQUATION` uses calendar-year-to-date profit because no tenant fiscal-year start is configured. If prior-year revenue/expense balances remain open, it skips this check instead of guessing retained earnings. `BANK_UNMATCHED` is skipped when no bank transactions have been imported. These limitations are included in the coverage object and displayed above the findings.

The assistant response includes structured finance findings; the frontend renders them in severity-grouped cards with evidence, “Why this matters”, reference chips and coverage gaps. The demo mode includes a clearly labelled fictional finance review preview. The system prompt instructs the assistant to call this a review aid, not an audit, and not to accuse people.

### Finance fixtures and tests

Fixtures cover clean books, an unbalanced journal, duplicate invoices, invoice-number gaps, backdated entries, negative stock, self-approval, duplicate supplier payments, unmatched bank activity, off-hours posting and an FX jump. A separate fixture seeds tax and AR discrepancies that the schema cannot substantiate; the exact expected result is no finding plus explicit skipped-check reasons. Tests also assert exact finding IDs, decimal precision, journal-line order invariance, balance-sheet profit handling, variance ranking, role denial, tenant scoping and no tenantId tool input.

## Frontend reference behaviour and known integration boundary

Reference chips navigate to the relevant module and dispatch `ariesforge:assistant-reference-open` with the record type, exact record id, label and destination page. The current legacy frontend still has a browser-local record store separate from the NestJS database, so a direct record drawer for a NestJS record is not guaranteed until those stores/routes are unified. The finance review cards still show the exact references and can emit the navigation event.

## Verification completed

- Backend source/behaviour suite: `cd backend && node --test test/*.test.cjs` — **107 passed, 0 failed**.
- Frontend suite: `cd frontend && node scripts/run-tests.js` — **193 passed, 0 failed**.
- Frontend build check: `python3 frontend/build.py --check` — passed.
- Frontend syntax/CSP check: `node frontend/scripts/check-syntax.js frontend/index.html` — all referenced assets and scripts passed; strict CSP passed; 202 unescaped interpolation warnings, below the existing baseline of 203.
- Strict TypeScript checking of the finance engine, finance repository and tool registry — passed with temporary external Nest/Prisma framework type stubs. This does not replace the full Nest build or generated Prisma client type-check.
- Finance fixture checks: clean fixture returns no findings; seeded fixtures return the exact expected findings; the tax/AR fixture reports schema coverage gaps without guessing.

## Not verified — do not treat as production approval

- `npm run build` in `backend/` failed because `nest` is not installed in this execution environment. The backend `node_modules` tree is absent/incomplete.
- `npx --no-install prisma validate` timed out. `prisma generate` was not run. Full Prisma schema validation and generated-client type checking remain unverified.
- `python3 frontend/tools/admin-e2e.py` could not launch Chromium because the Playwright Chromium executable is not installed. A tenant assistant browser test has been added at `frontend/tools/assistant-e2e.py`, but it could not be executed for the same reason.
- No live PostgreSQL migration, RLS enablement, or cross-tenant penetration test was run. The RLS SQL is a template only. Resolve the existing runtime/bootstrap database-role and refresh-token access model, then rehearse migrations and RLS against a disposable PostgreSQL database before applying them to a real environment.
- No live Anthropic request was made; provider configuration and live response behaviour remain unverified.
- No finance review was run against real company books. The fixture suite proves only the behaviours it covers; a qualified accountant must review real-book results before operational use.
- The in-memory per-user/per-tenant rate limiter is per API process, not distributed across replicas. Use a shared limiter before horizontal scaling.
- Stage 2/3 record references navigate to modules, but direct record drawers are not guaranteed while the browser-local frontend store and NestJS API store remain separate.

## Configuration and run notes

Set `ANTHROPIC_API_KEY` on the API server; leaving it empty disables both assistants. `ASSISTANT_MODEL` defaults to `claude-sonnet-5-5`; the shared client uses `PLATFORM_AI_MODEL` first when configured, then `ASSISTANT_MODEL`. Monthly defaults are Lite 0, Standard 300 and Full 1500; environment settings and the per-tenant `assistantMonthlyMessages` override apply as documented in `backend/docs/IN_APP_ASSISTANT.md`. The per-user rate limit defaults to 12/minute.

## Stage 4 — action list (approved by the owner; implemented below)

Scope that was proposed and approved:

1. Add exactly one write proposal action: `propose_correcting_entry` for a correcting journal **draft**. No supplier order, invoice, payment, message or other action is included.
2. Only `OWNER`, `ADMIN` and `ACCOUNTANT` may create, view, approve or reject these proposals, matching the current AccountingController roles. The model cannot provide tenantId or userId; both come from the verified JWT.
3. The model may submit only branch, transaction date, description, optional source reference, and journal lines (account id, debit/credit, currency). The server validates the branch and active accounts, exactly one positive debit/credit per line, effective stored FX rates, and equal non-zero base-currency totals. The server builds the summary from validated data; model-supplied summary text is ignored.
4. Proposal creation only writes a pending `TenantAiProposal` row. It never creates or posts a journal. A proposal expires after 30 minutes and is single-use. Rejection or expiry performs no business write.
5. Approval creates a **DRAFT** through the existing accounting service, tagged in audit metadata with `via: "assistant"` and the proposal id. Posting remains a separate, ordinary accounting action through the existing posting endpoint. This avoids one-tap posting of a model-suggested correction.
6. Require a different eligible user to approve than the user who created the proposal (separation of duties). Record created/approved/rejected/expired events in the tenant audit log without storing the original prompt or answer.
7. Add proposal list/approve/reject endpoints behind tenant JWT, TenantGuard and RolesGuard; use atomic single-use state transitions and tenant-scoped proposal reads.

**Approval:** the owner approved this scope, including the rule that approval creates a DRAFT journal only and never posts it.

## Stage 4 implementation update

Owner-approved scope implemented in the working tree:
- Added `AssistantJournalProposal` and `AssistantJournalProposalStatus` to Prisma schema and generated baseline SQL.
- Added the proposal table to the tenant RLS template.
- Added `propose_correcting_entry`, restricted to OWNER/ADMIN/ACCOUNTANT, with closed input schema and strict validation.
- Added tenant-scoped proposal list, approve and reject endpoints under JWT + TenantGuard + RolesGuard.
- Approval rejects self-approval, uses a conditional single-use state transition, expires proposals after 30 minutes, and creates a journal draft in the same transaction using the shared accounting journal creation path.
- The journal remains DRAFT; there is no call to the journal posting method.
- Added proposal and journal audit events without prompt/answer storage.
- Added proposal review UI for eligible roles; the UI explicitly states that approval creates a draft only.

Verification after Stage 4 changes:
- Backend automated tests: 112 passed.
- Frontend automated tests: 194 passed.
- Frontend build check and strict-CSP / JS syntax check passed.
- Prisma CLI and Nest CLI remain unavailable in the workspace. Global TypeScript checking cannot complete because project type packages are missing. No live PostgreSQL migration/RLS test or browser E2E run has been completed.

Status: Stage 4 implementation is present in source, but it is NOT production-verified or production-enabled. Do not deploy until dependencies are installed, `npm ci`, `npm run build`, `npm run prisma:validate`, `npm run prisma:generate`, migration/RLS integration, and browser E2E pass against a disposable test environment.

## Post-implementation audit fixes

- Baseline migration reconciled with `schema.prisma` (Platform tables, `TenantEdition`, licensing columns). It is hand-patched, not Prisma-generated: regenerate it with `npm run prisma:baseline` before deployment.
- Behavioural Stage 4 tests added (they run the real proposals and accounting services against an in-memory fake transaction).
- Proposal review shows account codes and names, branch, proposer and base-currency totals instead of raw ids.
- A proposal is refused when no other active OWNER, ADMIN or ACCOUNTANT could approve it.
- Proposals and real journals share one validation path (`AccountingService.prepareJournal`).
- Approving an expired proposal is audited as `ASSISTANT_JOURNAL_PROPOSAL_EXPIRED`.
- UI bug fixed: the "Draft created ... not been posted" confirmation was wiped by the list reload. Confirmations now use their own notice area, and rejection now confirms too.
- Browser E2E run in Chromium: admin console 76 passed; tenant assistant 43 passed (its mock was stale; it now returns a finance review and proposal data).
