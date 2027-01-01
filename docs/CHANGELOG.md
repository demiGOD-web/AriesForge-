# AriesForge changelog (backend phases 3–23)

Consolidated history of the NestJS backend migration, in phase order. Each phase's change notes are followed by its verification record where one existed. Content is unchanged from the original per-phase files; only headings were demoted one level.


---

## December 2026 (23) — web app data adapter, read side, slice 2: purchasing

- `AFAdapter.loadPurchasing` reads purchase orders (all pages), the goods received notes inside them, and supplier bills, in the old shapes. Failed reads are reported, never silent; a full bills page (200) is flagged because the backend cannot page bills yet.
- 3 new tests, including a round trip: the importer's open bills read back as the old unpaid bills with the same numbers, amounts and terms.
- Found: the backend accepts an explicit order number, so old numbers can be kept; supplier returns have no backend module (stay in the gap list).

## December 2026 (22) — web app data adapter, read side, slice 1

- New `frontend/js/af-adapter.js` (registered in `index.html`): turns backend rows into the shapes screens already read, for locations, materials, products with sizes, suppliers and the stock table. It has no network, storage or page access of its own (a test enforces this), skips unreadable rows with a reported reason, and never stops the rest.
- Round-trip test: importer plan, then adapter, reproduces the demo company's master data and stock quantities.
- New `docs/DATA_ADAPTER_PLAN.md` with the mapping, gaps and the three decisions: cut over without the gap screens first, 5 roles plus branch access, a connection required in release one.
- Nothing in the running app calls the adapter yet; the switch comes at cutover.

## December 2026 (21) — migration parity tests

- New `test/legacy-parity.test.cjs`: works out the old app's figures straight from the old company file with the old app's own rules (stock value per position, quantities, bills owed) and checks that what the importer loads, plus what it reports as skipped, adds up to them. Nothing can be lost without a reason.
- Found and fixed by it: a sized product's opening stock was costed at the product's cost; the old app (and now the importer) uses the size's own cost.
- Not covered by parity yet: recipe costs and payroll totals (the backend computes these itself and needs the real API to compare), customer balances (none in the old file).

## December 2026 (20) — migration tool, stage 3: open bills and the opening journal

- The importer now brings over unpaid supplier bills (as unapproved bills, matched by supplier and invoice number) and one posted opening journal: the old opening balances, inventory at opening stock value, the goods side of the open bills offset, and the difference to owner's equity. Accounts are matched by role or name, never by the old code, because old and new numbering differ.
- Safe to repeat: the journal is found by its reference; a journal that was made but not posted is posted on the next run; nothing is made while stock or bills failed.
- Checks: 2 new unit tests (planning and the runner, including balance, equity, a failed post and a partly failed run) and the e2e step now covers a bill and the journal against the real API.
- Not yet: customer balances (the old file has none), number series, open purchase orders.

## December 2026 (19) — migration tool, stage 2: recipes and opening stock

- The importer now also brings over recipes (only when the product and every material came over) and opening stock, split over lots with expiry dates and supplier lots for lot-tracked materials. New option `--opening-date`.
- Stock is entered only where the backend has no stock for that item, location and size, so repeating a run, even with the state file lost, never doubles it. A position with lots only partly entered is reported with how many went in.
- Checks: 2 new unit tests (planning, and the runner with a stand-in API including ids replaced, size labels turned into size ids, a half-entered position and a recipe whose material failed) and a longer end-to-end step (recipe once, stock once, with the right sizes and quantities).
- The bundled demo company now plans 10 recipes and 54 stock positions (62 movements) with 21 warnings (expired or missing lot expiry dates).
- Not yet: opening balances (customers, suppliers, cash, bank), chart of accounts, open documents, number series.

---

## December 2026 (18) — migration tool, stage 1: master data

- New `backend/scripts/legacy-import/` (plan.cjs, run.cjs; `npm run legacy:import`): reads the old web app's company JSON and creates locations, materials, products with sizes, suppliers, customers and staff in the backend through its normal API. See `docs/LEGACY_IMPORT.md`.
- Safe to repeat (state file, or matching by code or name), reports failed, skipped and adjusted rows, dry run needs no network, password only from the environment, no dependencies.
- `GET /api/inventory/warehouses` takes `?includeInactive=true` (default unchanged) so the importer can match inactive locations.
- Checks: 7 new unit tests (plan, runner against a stand-in API, command line) and a new end-to-end step that runs the importer twice against the real API. The bundled demo company plans cleanly (7 locations, 20 items, 3 suppliers, 37 staff).
- Not yet: recipes, opening stock by lot, opening balances, chart of accounts, open documents, number series set after import.
- Past history is deliberately not replayed; the old file stays as an archive.

---

## December 2026 (17) — step 7, part 5: staff shifts

- New backend module `/api/shifts/*` (migration `0028_shifts`): a roster of shifts (person, location, date, start and length in minutes so night shifts work, label), attendance marked after the day (present, late with minutes, absent, on leave, overtime, optional clock times) and timesheets per person per period.
- Nobody can be on two shifts at once, in the service and again in the database (checked under a lock, across midnight). A shift touching the end of another is fine. Only active staff can be rostered, between hire date and last working day.
- A timesheet needs every shift in the period marked. The database works out the totals, so nobody can submit different numbers. A second person must approve or reject it (with a reason). Shifts on a submitted or approved timesheet are locked; a rejected one frees them and the period can be submitted again.
- Reports: attention list (past shifts nobody marked, timesheets waiting, today's roster, staff with nothing rostered this week) and an attendance report per person with attendance rate and hours.
- Owners, admins and managers plan and decide; accountants read, so payroll can use approved timesheets; floor staff have no access. The staff list carries no pay.
- Checks: 61 database rule checks, 11 unit tests, a new end-to-end step. Not built: leave requests and balances, shift swaps, labour cost, feeding approved timesheets into payroll runs, a staff self-service clock-in (a staff sign-in is not linked to a staff record).
- Open-source check: the well-known HR and scheduling suites (Odoo, OrangeHRM, Frappe HRMS, Kimai) are whole applications in PHP or Python with copyleft or mixed licences, as far as I know, so none can be reused here; built in-house.

---

## December 2026 (16) — step 7, part 4: maintenance

- New backend module `/api/maintenance/*` (migration `0027_maintenance`): equipment (code `EQP-`, location, service interval, last service date) and work orders (`MNT-`, planned service or breakdown, priority, open → in progress → done or cancelled, cost).
- Equipment status (running, down, servicing) is worked out from its jobs, not stored. Anyone signed in can report a breakdown; managers run the jobs; accountants read the cost report.
- A planner opens one planned service for every machine that is due, overdue or never serviced, and is safe to run twice. Finishing a planned service resets the service clock in the database; repairs do not.
- Job cost is recorded for reporting only and is not posted to the ledger (repair bills arrive as supplier invoices, so posting would count them twice).
- Checks: 41 database rule checks, 11 unit tests, a new end-to-end step. Not built: spare-parts stock, meter readings, attachments.
- Open-source check: Atlas CMMS is Java and AGPL-3.0 (cannot be reused here); built in-house.

---

## December 2026 (15) — one shared theme file

### Added
- `ariesforge-theme.json` at the root of the repository: the light and dark colours, status colours and corner sizes. The desktop app reads it (compiled in, so nothing to ship) and applies it to its screens, so it now looks like the web app. The hard-coded status colours in the desktop screens now come from the same file.
- `frontend/server/theme-tokens.test.js` fails if the JSON and the web CSS variables disagree, if a value is not a plain #RRGGBB colour, or if body text, muted text or text on the primary colour falls below 4.5:1 contrast.

### Notes
- The web CSS is unchanged (strict CSP, frozen bundle). Changing a colour means editing the JSON and `frontend/styles/app.css`; the test tells you if you forgot one.
- The web app has several accent palettes; the JSON carries the default blue-navy one.
- Not compiled here (no Rust crates reachable in my sandbox): the desktop CI run is the first compile.

---

## December 2026 (14) — step 7, part 3: fleet and logistics

### Added
- Vehicles with service, insurance and licence dates; routes with ordered stops; deliveries (planned, ready, out, completed or cancelled) with proof of receipt or a failure reason at each stop and an optional link to the stock transfer that carries the goods; dispatch refused for expired papers or a vehicle or driver already out; fuel entries with an odometer that cannot go backwards and approval by a second person; attention list and a fleet cost report (distance, km per litre, cost per km, stop success).
- Migration `0026_fleet` (triggers and functions only), six tables and three enums in the baseline, a `ROUTE` number series, `test/sql/fleet-guards.sql` (65 checks), `test/fleet.test.cjs`, an end-to-end step and a CI step.

### Notes
- Existing databases need the six tables, three enums and the 0026 triggers added by hand.
- Not yet: posting approved fuel to the ledger, GPS positions, route optimisation, scheduled delivery times.

---

## December 2026 (13) — step 7, part 2: customer relations (CRM)

### Added
- Leads through a sales pipeline (new, contacted, qualified, proposal, won, lost) with a duplicate check on email, phone and name; winning only by converting to a customer (new or linked to an existing one), losing only with a reason; follow-up tasks that move to the customer on conversion; an append-only interaction log with system entries; pipeline forecast and win rate; stale-lead and overdue-task watch; a customer overview with sales and account balance.
- Migration `0025_crm` (triggers and one function only), three tables and five enums in the baseline, `test/sql/crm-guards.sql` (27 checks), `test/crm.test.cjs`, an end-to-end step and a CI step. Office team only: floor staff are refused.

### Notes
- Existing databases need the three tables, five enums and the 0025 triggers added by hand.
- Not yet: email or calendar integration, bulk import, reminders, lead scoring.

---

## December 2026 (12) — step 7, part 1: quality and food safety

### Added
- Critical control points and checks with verification by a second person, cold-chain units and temperature readings with excursions, instrument calibration, product weight specifications with a sample weight check, and an attention list (`/api/quality/*`).
- Migration `0024_quality_food_safety` (triggers and functions only), seven tables and eight enums in the baseline, `test/sql/quality-guards.sql` (38 checks), `test/quality.test.cjs`, an end-to-end step and a CI step.

### Notes
- Existing databases need the seven tables, eight enums and the 0024 triggers added by hand.
- Not yet: complaints and recalls, supplier quality, batch holds, location-limited access for floor staff.

## December 2026 (11) — accounting gaps, stage C: customer credit

### Added
- Credit limits, the `ACCOUNT` payment method at the till, credit notes back to the account, customer payments (with void), statements and ageing (`/api/receivables/*`).
- The posting run books sales on account to accounts receivable and customer payments to the bank or a clearing account; a payment voided after booking is flagged on the attention list.
- Migration `0023_customer_credit` (triggers and functions only), table `CustomerPayment`, column `Customer.creditLimit`, `test/sql/customer-credit-guards.sql` (31 checks), `test/receivables.test.cjs`, an end-to-end step and a CI step.

### Notes
- Sales on account and customer payments are in the company's base currency only.
- Existing databases need the enum value `ACCOUNT` on `PaymentMethod`, column `Customer.creditLimit`, table `CustomerPayment` and the 0023 triggers added by hand (the enum value in its own step first).

## December 2026 (10) — accounting gaps, stage B: bank reconciliation

### Added
- Bank accounts, statement import (safe to repeat), suggestions, matching, booking bank charges and interest in one step, and reconciliation with a preview (`/api/banking/*`).
- Migration `0022_bank_reconciliation` (triggers only), table `BankReconciliation`, `test/sql/banking-guards.sql` (26 checks), `test/banking.test.cjs`, an end-to-end step and a CI step.

### Notes
- Bank accounts are reconciled in the company's base currency. Foreign-currency bank accounts are not supported yet.
- Existing databases need column `BankTransaction.reconciliationId`, table `BankReconciliation` and the 0022 triggers added by hand.

## December 2026 (9) — accounting gaps, stage A: bills, payroll, write-offs, overhead

### Added
- Supplier bills had a table but no way to enter them. Now: enter, approve by a second person, pay in parts, void (`/api/procurement/supplier-bills`), with database guards (migration `0021_accounting_sources`).
- The posting run now also books approved supplier bills, supplier payments (with exchange differences), payroll runs and payroll payments, stock write-offs and adjustments, and production overhead.
- Ten more account roles and standard accounts; `GET /accounting/postings/attention` (posted bills later voided); `GET /accounting/production-variances`.
- The posting run skips what it cannot value (a write-off for an item with no cost) and says why, instead of failing.

### Fixed
- The list of waiting documents no longer stops after the oldest 500: documents that already have a journal are left out in the query.

### Still to come
- Customer credit (stage C), then the later migration steps.

## December 2026 (8) — step 6 of the data-model migration: accounting

### Added
- Account roles and a standard chart (`/api/accounting/mappings`, `/chart/seed`), so the system knows which account holds cash, sales, tax, inventory and so on.
- A posting run (`/api/accounting/postings/pending` and `/run`) that turns closed till sessions and goods receipts into balanced, posted journals: one journal per document, never twice, never blocking a till or a warehouse.
- Closed periods with a lock date the database enforces (`/api/accounting/lock`); only an owner can open a closed period again.
- Reversal of posted journals (`/journals/:id/reverse`) and a year-end close into retained earnings (`/close-year`).
- Trial balance, profit and loss and balance sheet (`/trial-balance`, `/profit-and-loss`, `/balance-sheet`).
- Migration `0020_accounting_guards` (triggers only), `test/sql/accounting-guards.sql` (28 checks), `test/accounting.test.cjs`, a new end-to-end step and a CI step.
- `npm run test:erp` now runs the lot, transfer, purchasing, sales and accounting suites as part of `test:all` (they were not wired into it before).

### Changed
- Posting a manual journal into a closed period now answers 400 with the closing date.

### Notes
- Not covered yet: supplier bills (clearing goods received not invoiced), stock write-offs, production variances, payroll posting, customer credit, bank reconciliation.
- Existing databases need 4 new `JournalEntry` columns, 2 tables, 1 enum and the 0020 triggers added by hand.

## December 2026 (7) — step 5 of the data-model migration: sales at the till

### Added
- Tills, till sessions (opening float, cash paid in/out/dropped, closing counts per payment method with the difference recorded), sales (tax, discounts by managers only, mixed payments, change, stock issued through the ledger), returns (restock or write-off, refund by method).
- Retry safety: a sale or return sent again with the same `clientRef` returns the one already recorded.
- Tax rates (`/api/tax-rates`, in percent) and `Product.salesTaxCode`.
- Migration `0019_sales_guards` (triggers only: one open session per till, sales balance to the cent, nothing edited, returns cannot exceed what was sold, expected cash must match the records), `test/sql/sales-guards.sql`, `test/sales.test.cjs`, a new end-to-end step, a new CI step.
- A new number series `TSN-` for till sessions.

### Notes
- Prices come from the catalogue; cashiers cannot change them. Card numbers in payment references are refused.
- Sales are not yet posted to accounting; the records hold everything the accounting step needs.

---

## December 2026 (6) — step 4 of the data-model migration: purchasing

### Added
- Supplier codes and payment terms, supplier edit / switch off, generated PO numbers, sizes on order lines.
- Goods receipts: partial deliveries that post stock through the ledger and create lots with supplier code, supplier lot and expiry.
- Cancel (nothing received) and close short (part delivered); order-level ordered / received / billed match; lots filterable by supplier.
- Migration `0018_purchasing_guards`, `test/sql/purchasing-guards.sql`, `test/procurement.test.cjs`, a new end-to-end step.

### Changed
- "Receive" no longer writes stock movements itself: it creates a goods receipt for everything outstanding. Costs are now the order price times the order's exchange rate (before, the price in the order currency was used as cost).

---

## December 2026 (5) — three real database roles, worldwide seed

### Added
- Role templates for the runtime and console roles, `test/sql/real-roles.sql`, and a second CI end-to-end pass with the API connected as the three restricted roles.
- Seed data for 249 countries and 153 currencies (was 54 and 42). Dial codes and VAT rates stay empty outside Africa until a company enters them.

### Fixed
- The auth role template was unusable with row-level security (no company could be created, no membership read, refresh tokens denied). It now has explicit policies on the tables it needs.
- The documented console grants were missing the AI proposal and usage tables and company usage reads.
- The doubled escape in the seed symbol for the Egyptian pound.

---

## December 2026 (4) — step 3 of the data-model migration: lots, expiry and transfers

### Added
- Lot tracking per item (`tracksLots`): lots with expiry and quality (released, hold, rejected); quantity derived from the ledger.
- First-expiry-first-out on issues, production consumption and transfers; expired, held and rejected lots are skipped.
- Production output creates a finished-goods batch with expiry from the product's shelf life.
- Transfers (send, receive, cancel, resolve a short receipt) with child lots at the receiver, `/api/lots`, `/api/transfers`.
- Migration `0017_lot_transfer_guards`, `test/sql/lot-guards.sql`, `test/lots-transfers.test.cjs`, new end-to-end step.

### Fixed
- Stock-count approval took its advisory lock with a different key from stock movements (missing size part), so the two did not
  exclude each other; both now use the same key. Counting is refused for lot-tracked items for now.

### Known gaps
Counting by lot, lot reservation, sender/receiver separation of duties, lot cost layers.

---

## December 2026 (3) — step 2 of the data-model migration: recipes and production

### Added
- Recipes per product and size (with a base recipe), reusable sub-recipes (icing, batter), other cost per batch, batch costing.
- Production runs: "suggest from recipe", then one transaction that issues the materials and receives the product at cost,
  with planned versus actual quantities. Runs are append-only.
- `StockLedgerService`, the single place that writes the stock ledger (manual movements and production use it).
- Migration `0016_production_guards` and 18 real-database checks (`test/sql/production-guards.sql`); new end-to-end steps.

### Fixed
- Advisory locks used `$queryRaw` on a function that returns nothing; changed to `$executeRaw` (payroll, stock counts, stock movements).

### Known gaps
- No lots or expiry on consumption, no reversal of a run, no recipe parts by batter weight or percentage, no accounting posting.
- Existing databases need the new tables and `0016` added by hand.

---

## December 2026 (2) — step 1 of the data-model migration: foundations

### Added
- Item kinds (material or product), unit, category, wing, barcode, shelf life, minimum level and reorder quantity.
- Sizes (variants) per product with their own price, cost and barcode; stock movements and stock on hand are per size.
- Locations with a type (bakery, outlet, warehouse, QC warehouse, other), central flag, zones and wings; generated codes.
- Gap-free, per-company document number series (`/api/numbering`) with the web app's prefixes. Items and locations use it now.
- Real-PostgreSQL concurrency test for numbering (CI step) and new end-to-end and row-level-security checks.

### Changed
- Stock on hand is summed in the database instead of reading every movement.
- A stock count for an item that has sizes is refused (counting by size comes later).

### Known gaps
- Purchase orders, invoices and counts do not carry a size yet. Existing databases need the new columns and tables added
  by hand (see `backend/prisma/migrations/README.md`).
- Nothing from this step has been compiled or run through Prisma in the sandbox; CI is the first compile and
  `prisma validate` / `migrate diff` check.

---

## December 2026 — owner-console security, importer fixes, real-database CI

### Added
- Owner console: sign a company out, sign one person out, lock and unlock a person, delete (soft, with typed
  confirmation) and restore a company. Tokens issued before a sign-out cut-off are refused. All actions are audited.
- Owner export `GET /api/tenant/export` (OWNER only, 3 per hour, no secrets, audited). The vendor console deliberately
  cannot read customer financial data.
- Real-database checks in CI: full migration chain on PostgreSQL 16, `test/sql/rls-isolation.sql` (13 checks), and an
  end-to-end API test (`test/e2e/api.e2e.mjs`).
- `scripts/list-routes.cjs` and the generated route index in `backend/docs/API.md`, with a test that fails when it is stale.
- `docs/DATA_MODEL_MIGRATION.md`: plan to make the backend the single source of truth.
- Large test inventory workbook for the Import Center.

### Fixed
- Import Center: a new product with several variants failed with "Unknown variant"; the Recipe BOM sheet was ignored;
  recipes could not refer to items in the same workbook; master rows with no quantity clashed with Warehouse Stock rows.
- Backend build wrote `dist/src/main.js`, so `start:prod` and the Dockerfile could not find `dist/main.js`
  (`tsconfig.build.json` added).
- Type error in the company export service found by CI.
- Docs wrongly said row-level security was active, and that no vendor console existed.

### Known gaps
- The web app still uses its own server; the backend is not connected to it.
- The API has not been run as the three real restricted database roles.
- The shipped seed has only African countries and currencies.
- Databases created before this change need the new session/lock/deletion columns added by hand
  (listed in `backend/prisma/migrations/README.md`).

---

## AriesForge backend continuation — Phase 3

### Added
- Role metadata decorator and `RolesGuard` with explicit OWNER/ADMIN/MANAGER/ACCOUNTANT/STAFF authorization.
- Tenant-country activation API: list active countries and activate/reactivate a country with a selected active operating currency.
- Tenant-scoped Branches API: list, get, create. New branches must belong to an active country already enabled for the tenant and use an active currency.
- Tenant-scoped Customers API: list, get, create, partial update. A selected customer country must be enabled for the tenant.
- Tenant-scoped Products API: list, create, partial update. SKU uniqueness remains tenant-scoped.
- All three modules obtain tenant identity from the verified principal and use `TenantPrismaService.run` for database work.
- PostgreSQL RLS SQL deployment template and a role/security matrix.
- Fixed tenant context initialization to use `$queryRaw` for PostgreSQL `SELECT set_config(...)`.

### Not yet production-ready
- No migration has been generated or applied and no live database has been touched.
- No dependency install, Prisma validation, TypeScript build, or integration test could be completed in this environment.
- RLS must not be enabled until authentication bootstrap is separated from normal tenant traffic.
- User invitations/member administration, audit logs, refresh tokens, password reset, throttling, soft-delete, pagination, and broader ERP endpoints remain future work.


---

## AriesForge backend phase 4 — authentication entry point and user management

- Added `/api/auth/me` for the authenticated identity, tenant summary and current membership role.
- Added tenant-scoped user membership listing, provisioning, role updates and membership deactivation.
- Owner protections: OWNER cannot be assigned through normal user management, transferred implicitly, or deactivated; only OWNER may create/promote/deactivate ADMIN memberships; self-deactivation is blocked.
- Added `frontend/client/nest-auth.js`, a browser client for NestJS authentication and the existing initial API modules.
- Added a separate `frontend/auth.html` company login/registration page.
- Kept the existing ERP index and legacy auth adapter in place pending a verified migration of its local user/session model and server data-store contract.

### Validation performed

- `node --check` passed for the new browser client and auth page script.
- Existing frontend asset/syntax check passed (26 script files, zero syntax problems).
- Existing frontend test suite: 163 passed, 6 failed. Failures are in legacy snapshot/data-file tests in `server/fixes.test.js` and `server/v282.test.js`; they are not auth-client tests. The baseline archive was not separately run for comparison, so these are reported as current suite failures rather than asserted regressions.
- NestJS dependency installation, Prisma validation, TypeScript build and database integration tests remain unrun because backend dependencies/database credentials are not available in this environment.


---

## Backend Phase 5 — NestJS frontend cutover readiness

- Hardened the NestJS frontend API client with authenticated Bearer requests, a session validation method, and automatic local token clearing on HTTP 401.
- Clarified that current logout is local token removal only; server-side revocation is not implemented yet.
- Added automated tests for login token handling, authenticated requests, expired-token cleanup, and local logout.
- Added the Phase 5 frontend cutover section below documenting the exact contract mismatch between the current legacy ERP shell and the NestJS API, plus the required safe cutover sequence.
- Kept the existing ERP shell unchanged because its operational API still uses legacy cookie sessions and `/api/db`; switching only authentication would break access to ERP data and is not safe.

### Verification

- `node --test client/nest-auth.test.js`: 3 passed.
- `npm run build:check`: passed.
- `npm run check:syntax`: passed; 26 script files checked.
- `npm test`: 172 total, 166 passed, 6 failed in existing legacy v282 snapshot/data integrity tests. No claim of a fully passing suite.
- Prisma validation, NestJS compilation, and database integration tests remain pending because dependencies/database are not available in this run.


---

## AriesForge — Phase 5: Frontend authentication cutover readiness

### Work completed in this phase

- Hardened `frontend/client/nest-auth.js` so authenticated API calls use the JWT Bearer header and a `401` clears the expired/invalid local access token.
- Added `validateSession()` to check the current JWT against `GET /api/auth/me` before a future frontend cutover.
- Documented that `logout()` currently removes the browser token only. It is **not** server-side token revocation; access tokens expire according to `JWT_EXPIRES_IN`.
- Added isolated Node tests for login token storage, Bearer authorization, 401 cleanup, and local logout.

### Critical migration boundary — do not switch the current ERP shell yet

The current `frontend/index.html` application still depends on the legacy Node/Express API exposed by `frontend/server/index.js` and `frontend/client/afstore.js`. It expects cookie-authenticated routes such as:

- `POST /api/auth/login` with `{ username, password }`
- `GET /api/auth/me` returning `{ ok, user, license }`
- `GET /api/db` and `PUT /api/db`
- Existing ledger, stock, payroll, audit, approvals, licensing, file, and operational endpoints.

The NestJS API currently exposes a different contract:

- `POST /api/auth/login` with `{ email, password, tenantSlug }`
- `GET /api/auth/me` returning `{ user, tenant, role }`
- Tenant-scoped users, branches, customers, products, and country endpoints.

These are not interchangeable. Redirecting the current ERP shell to NestJS authentication today would result in a valid NestJS JWT but would **not** authenticate the legacy cookie-based `/api/db` and operational routes. It could also leave the old local cache and server session with mismatched identity. This phase deliberately does not fake a session bridge or silently change the existing production login.

### Required cutover work

1. Port the remaining operational APIs (ledger, stock, payroll, approvals, audit, licensing, attachments/storage, and configuration) into NestJS with tenant-scoped Prisma transactions.
2. Replace `AFStore` endpoints with a NestJS data adapter and define a tenant-safe DTO contract for the current ERP document model.
3. Add refresh-token rotation and server-side revocation, password reset/email delivery, invitation acceptance, and login rate limiting.
4. Add a migration/import tool for existing tenant data; validate totals, identifiers, and country/currency settings before switching traffic.
5. Run cross-tenant integration tests with two tenants, including read, create, update, delete, export, file access, and background jobs.
6. Only after endpoint parity and migration tests pass, change `index.html` to use the NestJS login and remove the legacy Supabase Auth and cookie-auth paths.

### Security rules retained

- Supabase Auth **is** a supported identity provider for the frontend (see `IDENTITY_STRATEGY.md`). This document's earlier wording ("Supabase Auth is not the intended identity provider") described the *NestJS* target state only and contradicted the shipped Supabase sign-in path; it has been corrected. Both paths are supported and the choice is explicit, not accidental.
- JWT claims remain exactly `{ userId, tenantId, role }`.
- The API derives tenant identity from the verified JWT, never from a browser-supplied tenant ID.
- Do not use a Supabase service-role credential for ordinary tenant reads/writes under RLS.
- Do not enable the final RLS policy set until all tenant-owned tables and non-tenant bootstrap paths have been audited.


---

## AriesForge Phase 6 — migration inventory and production gates

This phase inspects the actual v283 project and documents the full legacy API surface and the safe cutover boundary. It deliberately does not switch the active ERP login or remove the legacy server: the legacy API still owns accounting, stock, payroll, sales, approvals, audit, license, fleet and snapshot workflows that have not been ported to NestJS.

See:

- `backend/docs/CUTOVER.md` for the route inventory, required domain modules and cutover gates.
- `backend/docs/CUTOVER.md` (production readiness) for implemented versus missing backend capabilities.
- `backend/docs/CUTOVER.md` (frontend test results) for actual frontend verification results.

This phase is documentation and source inspection, not completion of the ERP migration. The project must remain on the legacy API until every required cutover gate passes.


---

## Backend Phase 7 — operational domain foundation

- Added tenant-scoped accounting chart-of-accounts and double-entry journal APIs.
- Added effective-dated tenant exchange-rate management. Journal and invoice FX
  snapshots are resolved server-side from effective rates, not client-provided.
- Added warehouse and append-only stock-movement APIs with serialized stock
  availability checks and stock-on-hand projection.
- Added draft invoice create/list APIs with branch/customer/product ownership
  checks and historical currency/base-currency snapshots.
- Expanded Prisma schema with accounts, journals, journal lines, warehouses and
  stock movements.
- Expanded RLS deployment template and append-only triggers for posted journals
  and stock movement history.
- Corrected starter currency minor-unit metadata for zero- and three-decimal
  African currencies.
- Added API and remaining-cutover documentation.

Verification: frontend build check passed; frontend syntax/assets passed; 166 of
172 frontend tests passed (six legacy failures documented). TypeScript parser
reported no TS1xxx syntax diagnostics in new files, but full NestJS compilation
is blocked because backend dependencies and generated Prisma client are absent.
Prisma validation and database integration were not run.


---

## Backend Phase 8 — Procurement foundation

Added tenant-scoped supplier and purchase-order models, DTOs, service, controller and module. Purchase orders capture dated FX snapshots, require explicit approval before receipt, and create stock movement ledger entries when received. Added audit/approval schema foundations and expanded the RLS template's tenant-table inventory.

Verification is limited: archive structure and JavaScript checks are available; Prisma schema validation and NestJS compilation require installing backend dependencies and a PostgreSQL staging database. This phase is not production cutover approval.


---

## Backend Phase 8 follow-up

- Added tenant-scoped read-only audit API: `GET /api/audit?take=100`.
- Added audit events for supplier creation and purchase-order creation, approval, and receipt.
- Enforced maker-checker separation for purchase-order approval.
- Kept the legacy backend active; no frontend cutover or RLS activation was performed.
- Full Prisma validation, NestJS compilation, database migration, and integration/security tests remain unverified because dependencies/database are not provisioned in this workspace.


---

## Backend Phase 9 — Payroll foundation

- Added Employee, PayrollRun and PayrollLine schema models and migration `0009_payroll_foundation`.
- Added payroll employee and run endpoints with tenant/branch/country validation, FX snapshots, maker-checker approval, paid-state workflow and transactional audit events.
- Restricted payroll reads to OWNER/ADMIN/MANAGER/ACCOUNTANT.
- Added payroll RLS entries and approved-run immutability trigger to the reviewed RLS template.
- Documented that statutory rates are tenant-maintained and not inferred or invented; payment execution and statutory filing are not implemented.


---

## Phase 9 verification record — 2026-12-01

- Frontend build check: PASS.
- Frontend JavaScript syntax check: PASS (26 files, 0 syntax problems; 24 referenced assets present).
- Frontend test suite: 166 passed, 6 failed out of 172. Known legacy failures include truncated-document validation, supplier collection carry-over in the demo document, and rejection of a client-supplied PIN in snapshots. This is not a clean regression run.
- Backend TypeScript transpile/syntax pass: PASS for 71 `.ts` files using the globally available TypeScript transpiler; this is syntax/transpilation only, not a NestJS semantic type-check or build.
- Prisma schema validation/client generation: NOT RUN; Prisma CLI/package install unavailable (network/cache unavailable).
- PostgreSQL migration application/integration tests: NOT RUN; no database configured.
- Security/RLS deployment: NOT DONE. RLS SQL remains a reviewed template; bootstrap identity and database-role separation are still prerequisites.
- ZIP integrity: checked separately after packaging.

Do not interpret this record as production readiness.


---

## Backend Phase 10 — Audit-driven integrity hardening

See the audit findings remediation tracker below for the complete addressed/open tracker.

- Conditional payroll approval/payment writes prevent concurrent double-success.
- Creator, approver and payer must be distinct people.
- Tenant-wide advisory transaction lock serializes payroll period overlap checks and daily run-number allocation.
- Duplicate employee payroll periods are rejected across non-cancelled runs.
- Hire and termination dates are checked against the payroll period.
- Employee list results are capped at 100; MANAGER responses omit salary fields; list reads are audited.
- Payroll DTO amount and line-count limits added.
- Base net total is calculated from six-decimal rounded line-level base amounts.
- SQL migration adds forward-only payroll state, approved financial immutability, draft-only payroll line edits, non-draft deletion protection, and append-only AuditLog guards.
- Removed stale `backend/dist/` build output/cache from the source archive.

### Verification

- Backend TypeScript syntax transpilation: 71 files, zero syntax diagnostics (not a type-check/build).
- Frontend syntax: 26 files, zero problems; 24 assets present.
- Prisma validation, NestJS build, PostgreSQL migration application and concurrency integration tests remain unrun because dependencies/database are unavailable.
- A complete fresh-database baseline migration is still a deployment blocker.


---

## AriesForge audit findings — remediation tracker

This tracker records what the Phase 10 patch addresses and what remains unverified or open. A code change is not considered production-verified until tested against PostgreSQL and the generated Prisma client.

### Addressed in Phase 10 (code / SQL added)

- Payroll approve/pay race: conditional status updates now require exactly one affected row.
- Payroll separation of duties: creator, approver and payer must be distinct.
- Duplicate employee payroll periods: serialized tenant payroll creation plus overlap rejection for non-cancelled runs.
- Payroll state regression and edits: SQL guard permits only DRAFT→APPROVED/CANCELLED and APPROVED→PAID; approved financial fields are immutable.
- Payroll line tampering: SQL guard limits line changes to DRAFT runs.
- Approved payroll deletion: SQL guard rejects deleting non-draft runs.
- AuditLog mutation: SQL trigger rejects UPDATE and DELETE.
- Payroll validation: line count and amount bounds added; employee hire/termination dates checked.
- Base total rounding: base net is calculated from rounded line-level base amounts.
- Salary visibility: MANAGER employee-list responses omit salary fields; list reads are audited; list is capped at 100.
- Run numbering: tenant-scoped advisory transaction lock and daily zero-padded sequence replace Date.now-based identifiers.
- Stale Nest build cache: removed `backend/dist/` from the source archive.

### Still open / not verified

- Fresh-database migration baseline: not generated or verified. Existing migration directory still does not provide a proven complete baseline for Tenant, Branch, Country, Currency and all dependent tables.
- RLS: intentionally not enabled. Auth/bootstrap still needs a separate restricted database role or security-definer bootstrap path before tenant RLS can safely be deployed.
- Phase 10 SQL has not been applied to a PostgreSQL database; trigger behavior and cascade semantics need integration tests.
- Prisma schema validation and NestJS type/build validation have not run because project dependencies are absent.
- Payroll payment is still a status action, not a bank transfer or posted accounting journal. No double-entry ledger posting is created.
- Employee update/termination endpoints and draft cancellation endpoint remain absent.
- Salary read access outside the employee-list endpoint needs a full authorization audit; employee list role scoping still needs branch-level authorization policy.
- Procurement receipt concurrency/idempotency remains open.
- Accounting, invoice, supplier, PO and stock GET routes need full role/branch authorization review.
- Auth hardening remains: throttling, Helmet, closed/controlled registration, uniform unknown-user password verification, refresh rotation, password reset/change, revocation.
- Audit coverage remains incomplete for user/role changes, journal posting, invoices, inventory and other sensitive actions. Append-only trigger must be included in the actual deployed migration chain.
- Sequential statutory invoice/journal numbering, stock pagination, Supabase pooler/direct URL setup, storage policy verification, and comprehensive tests remain open.
- Legacy frontend regression suite previously reported 6 failures; no claim is made that those have been fixed.

### Verification performed for this patch

- TypeScript syntax transpilation: 71 backend source files, zero syntax diagnostics. This is not a NestJS type-check or build.
- Frontend syntax check: 26 script files, zero syntax problems; 24 referenced assets present.
- ZIP archive integrity: verified separately at packaging time.


### Addendum — audit patch 1 (Phase 22)

Resolved: baseline/`0011`–`0013` collision (migrations moved, guards + CI rehearsal), `trust proxy`, payroll draft
cancel, MANAGER access to run lines, login/forgot-password timing, `JwtStrategy` connection, placeholder `JWT_SECRET`,
broken `production-readiness.sh`, duplicate RLS templates. See the Phase 22 section below.
Verification: `npm run test:all` = 30 passed (behavioural tests with stubs; not a NestJS build or database run).
The open list above still applies except for the items named here.


### Addendum — Phase 23

Resolved: audit coverage for users/roles, accounting, invoices, inventory, exchange rates, tenant countries, branches,
products and customers (same-transaction, with IP/user agent); journal post race; journal/stock immutability moved into
migration `0011` with a database-side balance check. See the Phase 23 section below.
Verification: `npm run test:all` = 41 passed. The new SQL has not been run against PostgreSQL.


---

## Phase 11 — Database and authorization hardening

### Implemented in this workpack

- Added explicit role restrictions to financial and sensitive read endpoints:
  - Accounting account and journal listings: OWNER, ADMIN, ACCOUNTANT.
  - Invoice listing: OWNER, ADMIN, MANAGER, ACCOUNTANT.
  - Warehouse and stock listing: OWNER, ADMIN, MANAGER, ACCOUNTANT.
  - Supplier and purchase-order listing: OWNER, ADMIN, MANAGER, ACCOUNTANT.
- Purchase-order approval now uses a conditional `updateMany` compare-and-set, so
  simultaneous approvals cannot both succeed.
- Purchase-order receiving now claims the status transition with a conditional
  update before creating stock movements. The status change, stock movements,
  received quantities and audit write remain in one transaction; failure rolls
  the whole transaction back. Concurrent receiving requests cannot both claim it.
- Purchase-order DTO now bounds line count, text length, quantity and unit price,
  and validates decimal precision.
- Added `DIRECT_URL` to the Prisma datasource and documented pooled runtime versus
  direct migration connections.
- Moved the payroll-only migration out of the executable migration chain because
  a full-schema baseline would already create payroll tables. Moved template and
  migration notes out of the executable migration directory.
- Added PostgreSQL migration lock metadata and a reproducible baseline-generation
  script plus migration runbook.

### Not yet verified / still blocked

- A generated full baseline migration is not included: Prisma CLI/dependencies and
  PostgreSQL are unavailable in this environment. The script is provided, but it
  must be run and the resulting SQL reviewed and rehearsed before deployment.
- `prisma validate`, NestJS compilation, and PostgreSQL integration/concurrency
  tests could not be run here.
- RLS is still a template only. Authentication/bootstrap still needs a separate
  narrowly privileged path and database role design before RLS can safely be enabled.
- Branch-level membership authorization, accounting posting automation, sequential
  invoice/journal numbering, authentication throttling/refresh-token lifecycle,
  and full frontend cutover remain outstanding.

No production-readiness claim is made by this phase.


---

## Phase 11 verification report

- Backend TypeScript transpile/syntax pass: 71 source files, 0 syntax diagnostics.
- Frontend build check: passed.
- Frontend syntax check: passed; 26 JavaScript files, 0 problems; 24 asset references present.
- Frontend test suite: 166 passed, 6 failed (legacy `v282.test.js` failures; see test output from this work session). The known failures include truncated document accepted (expected 400, got 200), missing demo supplier collection, and snapshot PIN field accepted (expected 400, got 200).
- ZIP integrity: verified after packaging.
- Prisma validation / client generation: not run; Prisma CLI and backend dependencies are not installed, and npm registry access is unavailable in this environment.
- NestJS build: not run for the same dependency limitation.
- PostgreSQL migration rehearsal / RLS / concurrency integration tests: not run; no PostgreSQL instance or credentials are available.

Do not deploy this workpack to production. In particular, the generated full baseline SQL is still pending; follow `backend/prisma/migrations/README.md` and generate/review it in an environment with Prisma and a disposable PostgreSQL database.


---

## AriesForge Phase 12 — Authentication perimeter hardening

### Implemented
- Added Helmet security headers to the NestJS HTTP application. CSP is intentionally disabled here because the vanilla frontend may be hosted separately; set a strict CSP at the frontend/reverse-proxy layer after asset origins are finalized.
- Added global NestJS throttling (60 requests/minute per tracker) and stricter limits for registration (3/minute) and login (5/minute).
- Disabled public self-service registration by default. It is only enabled when `ENABLE_PUBLIC_REGISTRATION=true` is explicitly set.
- Login now executes bcrypt comparison even when no matching membership exists, using a fixed valid dummy bcrypt hash, reducing email/company enumeration through obvious timing differences.
- Added clean-build scripts to remove stale `dist/` output before NestJS compilation.

### Configuration
`ENABLE_PUBLIC_REGISTRATION=false` is the safe default. The in-process throttler is suitable only for a single API instance; multi-instance production deployments must use a shared Redis-backed throttler storage so limits cannot be bypassed by load balancing/restarts.

### Not completed / not verified
- Dependencies were declared but not installed in this environment; NestJS build and runtime tests have not been run.
- No refresh-token rotation, password recovery, email verification, invitation flow, or persistent session revocation was added in this phase.
- The migration baseline is still not generated. Do not run `prisma migrate deploy` against a fresh database until a complete baseline SQL migration is generated and validated against PostgreSQL.
- RLS remains intentionally disabled until bootstrap/authentication database roles are separated and tested.


---

## Phase 12 verification record

- Frontend build check: passed.
- Frontend JavaScript syntax: passed (26 files; 24 referenced assets present).
- Frontend test suite: 166 passed, 6 failed (legacy `v282.test.js` failures; includes truncated snapshot acceptance, missing supplier carry-over fixture, and snapshot PIN acceptance; remaining failures are recorded in test output).
- ZIP integrity: to be checked after packaging.
- NestJS compile/runtime: not run; NestJS dependencies are not installed in this environment.
- Prisma validation: not run; Prisma CLI/client are not installed in this environment.
- PostgreSQL/RLS integration: not run; no database connection is available.

Do not interpret source-level edits as a successful backend build or production readiness. Phase 12 only hardens the HTTP perimeter and registration/login behavior. Database baseline and tenant RLS remain release blockers.


---

## Phase 13 — Database readiness and tenant RLS coverage

### Implemented

- Expanded the tenant RLS template from its earlier partial table list to all tenant-owned Prisma models that carry `tenantId`.
- Added fail-fast checks so the RLS template refuses to run when an expected table is missing.
- Hardened baseline generation to generate into a temporary file and write only after validation and basic SQL-content checks; it never overwrites an existing baseline.
- Added `db:readiness` to check for required connection variables and a generated baseline without exposing credentials or modifying a database.
- Added package scripts for baseline generation and readiness checks.

### Not completed / not verified

- No Prisma CLI, installed dependencies or PostgreSQL instance were available in this environment.
- No baseline SQL was fabricated. Run `npm ci`, `npm run prisma:validate`, `npm run prisma:baseline`, then rehearse `prisma migrate deploy` against an empty disposable PostgreSQL database.
- RLS is still NOT safe to enable until login, registration and JWT membership validation use a separately restricted bootstrap path.
- RLS policy template still requires review of actual grants and direct cross-tenant integration tests.


---

## Phase 14 — Refresh-token lifecycle and RLS template correction

### Implemented
- Added opaque refresh credentials generated from a cryptographically secure random source.
- Persist only SHA-256 token hashes; never persist or log the raw refresh credential.
- Added refresh-token rotation with a conditional database update so concurrent reuse of one token can succeed only once.
- Added revocation endpoint and expiry enforcement (configurable `REFRESH_TOKEN_DAYS`, bounded to 1–90 days; default 30).
- Re-check user, tenant and active membership before rotating credentials.
- Added `RefreshToken` Prisma model and SQL migration `0011_refresh_tokens`.
- Added refresh-token table to the tenant RLS deployment template.
- Corrected malformed dynamic SQL quoting in the tenant RLS template.

### Endpoints
- `POST /api/auth/refresh` — body `{ "refreshToken": "..." }`; rotates refresh token and returns a new access/refresh pair.
- `POST /api/auth/revoke` — body `{ "refreshToken": "..." }`; revokes the supplied refresh token.

### Important limitations
- The access JWT payload remains `{ userId, tenantId, role }`.
- AuthService still uses the general Prisma connection for pre-tenant login/registration and refresh-token lookup. Therefore RLS MUST NOT be enabled yet. A separately privileged bootstrap/auth connection or narrowly scoped security-definer functions remain required.
- SQL migration assumes the existing `User` table and is not a complete fresh-database baseline.
- Password reset/change, email verification, MFA, Redis-backed throttling, and PostgreSQL integration tests remain outstanding.
- Prisma generation/validation and NestJS build require dependencies and a database environment; not asserted as passed here.


---

## Phase 14 verification

- Source-level review: refresh tokens are random 48-byte values; only SHA-256 hashes are stored.
- Rotation uses `updateMany` with `revokedAt IS NULL` and unexpired predicate; count must equal one.
- Membership and tenant status are revalidated on refresh.
- RLS SQL dynamic quoting corrected and RefreshToken included in tenant table coverage.
- Not run: Prisma validate/generate, NestJS compile, migration deployment, PostgreSQL concurrency integration, full frontend regression suite.
- Deployment warning: do not apply RLS until auth/bootstrap DB access is separated and tested.


---

## AriesForge phases 15–20 implementation record

This workpack advances the codebase across phases 15–20. It is not a production sign-off. Items marked foundation/audit remain incomplete until their service workflows and integration tests are implemented.

### Phase 15 — password lifecycle (implemented foundation)
- Added password change, forgot-password and reset-password endpoints with throttles and DTO validation.
- Reset tokens are cryptographically random, SHA-256 hashed at rest, expire, are single-use under a conditional update, and are invalidated after a successful password change/reset.
- Password changes/resets revoke all active refresh sessions.
- Added a configurable HTTPS delivery adapter (`PASSWORD_RESET_DELIVERY_URL`, secret, `APP_PUBLIC_URL`). No provider is assumed or credentials embedded. Delivery errors intentionally do not change the generic public forgot-password response.
- Email verification is not implemented in this phase.

### Phase 16 — bootstrap/runtime separation (partial; RLS deliberately gated)
- Added a dedicated `BootstrapPrismaService` using `AUTH_DATABASE_URL`; production startup fails if it is absent.
- AuthService identity, tenant-discovery, registration and refresh-token operations use the bootstrap connection; ordinary tenant modules continue through `PrismaService` + `TenantPrismaService`.
- Added a restricted-role SQL template. It is a starting grant set and must be reconciled with actual schema, ownership, migrations and provider role semantics.
- RLS is NOT production-enabled. Login/registration still require carefully designed access to identity and tenant membership records while no tenant context exists. Do not apply tenant policies until that bootstrap path is implemented with reviewed policies or security-definer functions and integration-tested under non-BYPASSRLS roles.

### Phase 17 — supplier AP and bank reconciliation (schema foundation)
- Added supplier invoice, supplier payment, bank account and bank transaction models, indexes, tenant relations and migration `0013_supplier_ap_bank_reconciliation`.
- Added tenant RLS coverage entries for the new models.
- Supplier invoice matching/approval/payment APIs, bank import adapters, matching rules and reconciliation controller are NOT yet implemented.

### Phase 18 — accounting automation (not complete)
- Existing double-entry journal foundation remains in place; this phase has not yet delivered posting mappings, automatic AP/AR/payroll/inventory journal generation, period locks, reversal workflows or reconciliation-to-ledger posting. The new AP/bank schema is groundwork only. Do not represent this phase as complete.

### Phase 19 — frontend/API parity (audit tooling only)
- Added a route/reference inventory script to compare NestJS controller routes against legacy frontend API calls.
- No legacy API has been retired or rewritten. Full endpoint-by-endpoint parity, browser workflow verification and cutover remain outstanding. Preserve the vanilla HTML/CSS/JS frontend.

### Phase 20 — automated regression/security checks (partial)
- Added seven Node built-in tests for password token hashing/one-use claims, session revocation, JWT claim shape, transaction-local tenant context, bootstrap URL/role guardrails, RLS model coverage and no token logging.
- Added environment-level production readiness checks and scripts.
- These are static/security regression checks, not a substitute for Prisma validation, PostgreSQL migration tests, RLS cross-tenant tests, API e2e tests, race tests, browser tests or deployment verification.

### Verification performed
- `node --test backend/test/phase15-20-security.test.cjs`: 7 passed.
- Package JSON parse: passed.
- Shell syntax checks: passed.
- ZIP integrity: run separately when packaging.
- Not run: `prisma validate`, `prisma generate`, NestJS build, migrations against PostgreSQL, RLS runtime tests, SMTP/provider delivery, end-to-end API/browser tests. Dependencies and a live PostgreSQL instance were not available in this workspace.


---

## Phases 15–20 verification status

| Area | Status | Evidence / limitation |
|---|---|---|
| Password change/reset | Foundation implemented | Static assertions pass; no live database or delivery provider test |
| Bootstrap DB connection | Implemented, production role unverified | Separate AUTH_DATABASE_URL; SQL grants are a template |
| Production RLS | Intentionally gated | Do not enable until bootstrap access is safely resolved and tested |
| Supplier AP/bank | Prisma schema + migration foundation | No API workflows or database migration execution |
| Accounting automation | Outstanding | Automatic journals, period locks, reversals and mapping remain |
| Frontend parity | Audit script only | Legacy API retirement prohibited pending parity proof |
| Automated tests | Partial | 7 static Node tests pass; no NestJS/Prisma/Postgres e2e suite |

Run:
- `npm run test:security`
- `npm run production:check` (with environment loaded)
- `npm run endpoint:parity-audit`
- `npm run prisma:validate` and `npm run build:clean` in an environment with dependencies and database schema toolchain installed.


---

## AriesForge Phase 21 — deployment, production verification and controlled cutover

### Delivered in this phase

- NestJS liveness endpoint: `GET /api/health/live` (process-only).
- NestJS readiness endpoint: `GET /api/health/ready` (checks both tenant/runtime and bootstrap database connections; returns 503 on failure and does not expose credentials/errors).
- Graceful shutdown hooks and configurable bind host; production defaults to loopback unless explicitly overridden for a container.
- Multi-stage, non-root backend Docker image and Docker Compose deployment with loopback-only published port and readiness healthcheck.
- nginx TLS reverse-proxy template.
- GitHub Actions backend CI workflow for Prisma validation/generation, security tests and NestJS build.
- Explicit production release gate requiring environment checks and human cutover approval. Legacy API retirement is blocked until parity and rollback evidence are supplied.

### Deploy procedure

1. Provision a supported Node 22 / Docker host and managed PostgreSQL (Supabase PostgreSQL is supported).
2. Create separate least-privilege credentials for `DATABASE_URL` and `AUTH_DATABASE_URL`; keep `DIRECT_URL` migration-only. Do not use Supabase `service_role` as the normal database connection.
3. Populate secrets from a secret manager. Never commit `.env`.
4. Review and execute migrations against a staging database first: `npx prisma migrate deploy`.
5. Build and run: `docker compose -f compose.production.yml up -d --build`.
6. Configure nginx with `deploy/ariesforge-api.nginx.conf`, replace the example hostname/certificate paths, issue TLS certificates, then validate with `nginx -t`.
7. Verify `GET /api/health/live` and `/api/health/ready`, authentication, tenant isolation, backup restore, monitoring, and rollback in staging before production.
8. Run `npm run release:gate` only after the release owner has verified all required evidence and explicitly sets `LEGACY_CUTOVER_APPROVED=I_HAVE_VERIFIED_PARITY_AND_ROLLBACK`.

### Cutover decision

**Legacy API retirement is NOT authorized by this workpack.** The prior Phase 15–20 evidence explicitly says frontend endpoint parity and browser workflow verification are outstanding. Do not remove or disable the legacy API until every frontend workflow has an owner, NestJS endpoint mapping, passing integration/browser tests, reconciled data behavior, monitoring, and a tested rollback plan. The gate intentionally blocks by default.

### Not performed / production sign-off still required

- No production server, domain, DNS, TLS certificate, secrets, CI runner or PostgreSQL credentials were provided; no live deployment was performed.
- No real database migration, backup/restore, load test, disaster recovery drill, penetration test, RLS cross-tenant test, or browser end-to-end test was run.
- RLS remains gated as documented in Phase 16. Do not enable it until bootstrap access and runtime grants are independently reviewed and integration-tested under non-owner, non-BYPASSRLS roles.
- Supplier AP APIs, full accounting automation and frontend parity remain incomplete per Phase 15–20 verification. Phase 21 cannot certify those systems as production-ready.

### Verification commands

From `backend/` with dependencies installed:

```bash
npm install
npx prisma validate
npx prisma generate
npm run test:security
npm run build:clean
npm run endpoint:parity-audit
```

`npm run release:gate` is a final controlled release check, not a deployment command. It requires production secrets and explicit cutover approval.


---

## Phase 21 verification record

### Implemented
- Public liveness and database readiness endpoints for the NestJS API.
- Graceful shutdown hooks and explicit production bind behavior.
- Non-root multi-stage Dockerfile, loopback-bound Compose service and container healthcheck.
- nginx TLS reverse-proxy template.
- GitHub Actions backend CI workflow.
- Release gate requiring production database/JWT configuration and explicit legacy-cutover evidence token.
- Deployment/cutover procedure and explicit list of production sign-off blockers.

### Checks run in this workspace
- `npm run test:all`: **11 passed** (7 Phase 15–20 security checks + 4 Phase 21 deployment checks).
- `npm run endpoint:parity-audit`: completed and produced route inventory. It identified frontend `/api/session` usage and explicitly warns that inventory is not parity proof.
- `bash -n` for release, production-readiness and endpoint-audit scripts: passed.
- Backend `package.json` parse: passed.
- ZIP integrity: checked after packaging.

### Not run
- Prisma validate/generate, NestJS TypeScript build, Docker image build, GitHub Actions execution, nginx validation, live HTTP health probes, PostgreSQL migration deployment, RLS isolation tests, backup/restore, load/penetration tests and browser E2E tests.
- No production host/domain/secrets/DB credentials were supplied. This phase does not claim a live deployment.

### Cutover status
**Legacy API retirement remains blocked.** The endpoint inventory exposes unresolved parity work (including `/api/session`) and is not sufficient to switch traffic. Phase 17/18 workflows also remain incomplete according to the Phase 15–20 verification record. Keep the legacy API available until full endpoint and workflow parity, data reconciliation, monitoring and rollback are demonstrated.

**RLS remains gated.** Do not enable production RLS until bootstrap identity access and grants are tested using reviewed, non-owner/non-BYPASSRLS database roles.


---

## Phase 22 — audit patch 1 (2026-12-02)

Fixes for findings 1–7 and 8 of the v0.1 re-audit. All changes are covered by
`npm run test:all` (30 tests). The new tests execute the patched code with
NestJS/Prisma/bcrypt stubbed, and each was checked to FAIL when its fix is reverted.

| # | Finding | Change |
| - | --- | --- |
| 1 | Baseline would collide with `0011`–`0013` | Moved to `prisma/docs/superseded-by-baseline/` (unchanged). Only `0010` stays executable. `generate-baseline.sh` and `db-readiness.sh` refuse any other migration that creates tables/enums. CI now rehearses `migrate deploy` + `migrate diff --exit-code` on Postgres 16. |
| 2 | No `trust proxy`: one shared rate-limit bucket behind nginx | `main.ts` trusts 1 hop in production (`TRUST_PROXY_HOPS` overrides, validated). nginx now overwrites `X-Forwarded-For`; `/api/health/ready` is not proxied publicly. |
| 3 | Bad payroll draft permanently blocked its period | New `POST /payroll/runs/:id/cancel` (DRAFT→CANCELLED, compare-and-set, audited). |
| 4 | MANAGER could read per-employee pay via `GET /payroll/runs` and create runs | Run read/create/cancel limited to OWNER/ADMIN/ACCOUNTANT. |
| 5 | Login and forgot-password timing leaks | Dummy bcrypt hash generated at the real cost (shared `BCRYPT_COST`); reset mail not awaited and response held to a 400 ms floor. |
| 6 | `JwtStrategy` used the tenant runtime connection | Uses `BootstrapPrismaService`; selects only status/role (no password hash). |
| 7 | Placeholder `JWT_SECRET` passed the length check; readiness script crashed | `assertStrongJwtSecret` rejects placeholders/low variety at startup. `production-readiness.sh` fixed and now called by `release-gate.sh`. |
| 8 | Two drifting RLS template copies | Single `prisma/security/rls-template/tenant_policies.sql`, includes AP/bank tables, no duplicate payroll triggers; RefreshToken intentionally excluded (auth plane). A test fails if a `tenantId` model lacks a policy. |

### Behaviour changes to know about
- `GET/POST /payroll/runs` now return 403 for MANAGER.
- Servers refuse to start with the `.env.example` JWT placeholder.
- In production the API trusts one proxy hop. If it is exposed without nginx, set `TRUST_PROXY_HOPS=0`.
- Password-reset responses take at least 400 ms.

### Still open (not changed here)
- `0000_baseline` is still not generated (needs Prisma CLI + Postgres): run `npm run prisma:baseline`, commit it, then CI goes green.
- Correcting an APPROVED payroll run (reversal/adjustment design); final pay for terminated employees (status filter).
- RLS not enabled; the auth role needs policies/security-definer functions first; the bootstrap connection now also serves every JWT check, so size its pool.
- Audit coverage for users/roles, journals, invoices and stock; sequential invoice/journal numbers; stock pagination.
- Journal/stock immutability triggers are still only in the RLS template, not a migration.
- Lockfile (`package-lock.json`), `npm ci`, pruning dev dependencies from the image; `connection_limit=1`.
- Refresh-token reuse does not revoke the whole session family; expired tokens are never purged.
- Nothing here was run against Prisma or PostgreSQL.


---

## Phase 23 — audit trail coverage and ledger guards (2026-12-02)

`npm run test:all` = 41 tests passing. Each new behavioural test was checked to fail when its fix is reverted.

### 1. Audit trail now covers every state-changing endpoint
- New `TenantPrismaService.runAudited(tenantId, actorUserId, work, spec)`: the audit row is written in the SAME
  transaction as the business change. If the audit insert fails the operation fails; if the work fails nothing is logged.
  `spec` is the last argument on purpose: TypeScript only infers the result type (`r => r.id`) when it sees `work` first.
  Typos in `r.<field>` are compile errors.
- Audit rows now carry `ipAddress` and `userAgent` (request-context middleware, registered after `trust proxy`).
- Newly audited: user create / role change / deactivate (role from→to, never e-mail or password), chart-of-accounts create,
  journal create / post, invoice create, warehouse create, stock movement create, exchange rate create, country activation,
  branch create, product create / update, customer create / update (changed field NAMES only, no PII values).
  Payroll and procurement were already audited (they still write directly; same guarantees).
- Not audited yet: authentication events (login, refresh, logout, password change/reset). They run on the separate
  identity connection, whose role has no INSERT on `AuditLog` by design.
- `test/audit-behavior.test.cjs` parses every controller with the TypeScript compiler and fails if any POST/PATCH/PUT/DELETE
  handler reaches a service method without `runAudited(` / `auditLog.create(`. New endpoints cannot silently skip audit.
- Signature changes (controllers updated): `createAccount`, `createWarehouse`, `activateCountry`, branch/product/customer
  `create`/`update`, invoice `create` and exchange-rate `create` now take the acting `userId`.

### 2. Journal posting is race-safe
`postJournal` now uses a compare-and-set from DRAFT (`updateMany ... status: 'DRAFT'`); a concurrent second post returns
409 instead of tripping the database trigger with a 500.

### 3. New migration `0011_ledger_immutability_guards` (triggers only)
Moved out of the RLS template into the executable chain and tightened:
- Journal entry: DRAFT editable; POSTED may only become REVERSED (nothing else changes); REVERSED final; delete only while DRAFT.
- Database-side posting check: at least 2 lines and base debits = base credits ≠ 0.
- Journal line: the OLD and the NEW parent are both checked, so a line cannot be moved out of a posted journal.
- Stock movements: UPDATE/DELETE rejected. TRUNCATE blocked on JournalEntry, JournalLine, StockMovement and AuditLog.
- `prisma/security/rls-template/tenant_policies.sql` no longer contains any trigger.
- **Not executed against PostgreSQL** (none available here). Rehearse on a disposable database (`prisma/migrations/README.md`).
- Operational consequence: a tenant with posted journals, stock movements or audit rows can no longer be deleted by cascade;
  offboarding becomes a deliberate DBA procedure that disables these triggers.

### Still open
- `0000_baseline` generation and the fresh-database rehearsal; `package-lock.json`.
- Auth event auditing (needs a decision on an audit-capable role or an `auth_events` table).
- Journal and invoice numbers are still `JRN-/INV-<uuid>`, not sequential. Poster = creator is still allowed for journals.
- Correcting an APPROVED payroll run; reversing-entry workflow for journals (the DB now permits POSTED→REVERSED only).
- Stock `stock()` is still unpaginated; RLS still disabled; Docker image still ships dev dependencies.
- Product price changes log field names, not old→new values.



---

## Phase 24: platform (SaaS owner) console and licensing

- **Added** `src/platform/`: owner-only API at `/api/platform` with its own login (password plus authenticator code,
  one use per code, lockout), token (separate secret, `typ: "platform"`), network guard, database connection
  (`PLATFORM_DATABASE_URL`) and append-only audit log. Tenant list and detail, suspend, reactivate, licence updates, stats, audit.
- **Added** licensing on `Tenant`: `edition` (LITE, STANDARD, FULL), `trialEndsAt`, `subscriptionEndsAt`, `graceDays`,
  `maxUsers`, `maxBranches`, `suspendedAt`, `suspendedReason`; models `PlatformAdmin` and `PlatformAuditLog`;
  migration `0012_platform_audit_guards` (append-only triggers).
- **Changed** tenant API: an expired trial or subscription (after its grace period) is refused on every request, at
  login and at refresh. Creating a user or branch beyond `maxUsers` or `maxBranches` is refused.
- **Added** `npm run platform:create-admin`; `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET`, `PLATFORM_JWT_EXPIRES_IN`,
  `PLATFORM_ALLOWED_IPS` in `.env.example`. **Production now requires the first two:** the readiness script and the
  release gate check them, and the app refuses to start without them.
- **Added** the web console `frontend/admin.html` (see `frontend/README.md`): overview, companies, company detail,
  licence editor, suspend / reactivate / cancel, audit log; mobile-first, light and dark.
- **Tests:** `test/platform-behavior.test.cjs` (14 tests: licence states, RFC 6238 vectors, login hardening, token
  isolation, suspend and reactivate, plan limits, route guards, migration). The audit-coverage test now accepts the
  platform audit writer. Not yet verified: `nest build` and a real database (this was written without
  `node_modules`; run `npm install && npm run build && npm run test:all`).


---

## Phase 25: admin assistant

- **Added** `src/platform/ai/`: an AI assistant for the platform owner at `/api/platform/ai` (status, chat, proposals,
  approve, reject). It reads platform data through five read-only tools and can only *propose* suspend, reactivate and
  licence changes; the owner approves each one in the console, and it then runs through the existing service, tagged `via: "ai"`.
- **Added** `PlatformAiProposal` and `PlatformAiUsage` models, server-built proposal summaries, 30-minute single-use
  proposals, a daily token budget, validation of every tool input, and audit events `AI_CHAT`, `AI_PROPOSAL_CREATED`,
  `AI_PROPOSAL_APPROVED`, `AI_PROPOSAL_REJECTED` (no prompt or answer text is stored).
- **Added** the Assistant page in the console (chat, suggested questions, approval cards, a "waiting for your approval" list, copyable
  drafts) and demo assistant in `tools/admin-mock-server.js`.
- **Settings:** `ANTHROPIC_API_KEY` (optional; empty switches the assistant off), `PLATFORM_AI_MODEL`, `PLATFORM_AI_DAILY_TOKENS`.
- **Tests:** `test/platform-ai-behavior.test.cjs` (12 tests: validators, approval flow, tool loop with a scripted model,
  injection, budget, provider errors, structure) and 22 more browser checks in `tools/admin-e2e.py`. Not yet verified against the
  real provider or `nest build`.

---

## AriesForge v283 — audit fixes

### Bugs found in the v283 split
1. **448 mangled tags.** The style-to-class rewrite turned `<div style="…">` into
   `< class="afs-N"div>` inside JS string literals (`app-main.js` 383, `modules-documents.js` 31,
   `modules-setup-wizard.js` 13, `modules-live-fleet.js` 10, `ui-ux-layer.js` 4,
   `modules-architecture-p4-p5/p6/p7.js` 7). The text showed on screen (top bar, avatar, sidebar)
   and skewed layouts. Repaired to `<div class="afs-N">`; no tag had a second class attribute.
2. **`<style>` blocks inside HTML strings** (home screen `HOME_CSS` and others) were blocked when
   assigned to `innerHTML`. New `afHoist()` moves them into constructed stylesheets at page render.
3. **Inline `style=` on Documents/Calendar sidebar icons** (5 violations on every screen). Icons now go
   through `afStyleAll`; emoji fallbacks use `.afx-emoji`.
4. **Inline `onclick="window.print()"` (x2)** → `data-print` + one delegated listener.
5. **Inline `onsubmit="return false"` on the chat composer** → delegated `submit` listener, so Enter
   cannot natively submit the form.
6. **Print-document popup** wrote a `<style>` that the inherited CSP blocks → now a constructed
   stylesheet inside the popup.

### Guard added
`scripts/check-syntax.js` now fails on `< class="afs-N"` and on inline event handlers in `js/**`.
It reports 9 failing files on the original v283 and 0 on this build.

### Verification (headless Chromium, demo mode, admin)
- 35 screens visited + 81 in-screen button clicks: 0 CSP violations, 0 page errors, no garbled text.
- Chat composer: Enter does not reload or navigate.
- `data-print` listener fires `window.print()`.
- `check-syntax.js`: 25 files, 0 problems. `build.py --check`: exit 0.

### Not verified / open
- **The shipped zip has no `data/` folder.** 6 server tests (F5, F13, F14, C1 x2, H3) fail on the
  *unmodified* v283 for that reason (F14 reads `data/db.json`, `data/ledger.json`, `data/demo/db.json`).
  Restore those seed files to get the claimed 169/169.
- The Print button on the screen that renders it, and the print popup, were not exercised end to end
  (the listener was tested with an injected button).
- Coverage is 35 screens and 81 clicks, not every modal, drawer, or wizard path. A `<style>` still
  appears in the website-export HTML builder; that is generated output, not in-app DOM.
- `app.css` still holds ~1,185 `!important` `.afs-N` classes.


## 2026-12-31 — Frontend migration Stage 3

- Added the React stock count review page, synced-count decisions, count sheets, auditor spot checks and personal count history using existing NestJS APIs.

## 2026-12-31 — Frontend migration Stage 4: Procurement & Purchasing

- Expanded purchase orders with draft creation, multi-line catalog/variant entry, maker-checker approval, partial goods receipt, cancellation, close-short and three-way match.
- Added supplier bill entry, approval, partial payment, voiding and cross-currency match warnings.
- Added supplier activation/deactivation controls.
- Reused existing NestJS procurement APIs and preserved backend ledger, exchange-rate and maker-checker rules; no backend/database changes.
- See `docs/FRONTEND_MIGRATION_STAGE_4_IMPLEMENTATION.md` for scope and validation limitations.

## 2026-12-31 — Frontend migration Stage 5: Sales & POS

- Added React Sales & POS workspace, sales history, returns and till-session views.
- Connected sale creation, manager discounts, returns, till opening and till closure to existing NestJS endpoints.
- Preserved server-side tax, settlement, stock ledger, return and cashier-count validation.
- Added navigation entries for the Sales workspace in classic and desktop layouts.

## 2026-12-31 — Frontend migration Stage 5: Sales & POS

- Added React Sales & POS workspace, sales history, returns and till-session views.
- Connected sale creation, manager discounts, returns, till opening and till closure to existing NestJS endpoints.
- Preserved server-side tax, settlement, stock ledger, return and cashier-count validation.
- Added navigation entries for the Sales workspace in classic and desktop layouts.

## 2026-12-31 — Frontend migration Stage 6: Accounting & Finance

- Added Accounting & Finance workspace with chart of accounts, journal entries, automatic posting queue and core financial reports.
- Connected to existing NestJS accounting endpoints; no backend or database changes.
- Added standard chart initialisation, balanced draft journal creation, explicit journal posting, pending document posting, trial balance, P&L and balance sheet views.

## 2027-01-01 — Frontend migration Stage 17: Manufacturing part 1

- Added manufacturing planning (with a new `ProductionPlan` table), yield and variance, and materials consumption. See `docs/FRONTEND_MIGRATION_STAGE_17_IMPLEMENTATION.md`.
