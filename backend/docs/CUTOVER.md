> **Update (Dec 2026):** the owner decided the backend becomes the single source of truth. The plan, domain map and
> cutover gates are in `docs/DATA_MODEL_MIGRATION.md`. The "implemented surface" sentence below is out of date: the backend
> now also has stock, accounting, invoices, purchasing, payroll, banking, approvals, audit, stock-count sync and a platform
> console. The route table below is still a correct list of legacy routes.

# AriesForge cutover, readiness and deployment

Everything needed to decide whether and how to move from the legacy API to NestJS: the route inventory and gates, production-readiness status, remaining work, frontend migration rules, latest frontend test results, and the deployment quick reference.


---

## AriesForge legacy-to-NestJS cutover matrix

### Current cutover decision

**The legacy API remains the active operational API. Do not remove `frontend/server/` or switch the ERP UI to NestJS yet.** The legacy API currently owns workflows that have no equivalent NestJS persistence model or controller. Switching authentication alone would strand those workflows.

The NestJS API is built and tested in CI on a real PostgreSQL (see `../README.md`) but nothing uses it yet. It covers sign-in with refresh tokens, users, company set-up, customers, products, exchange rates, accounting journals, stock movements, invoices, purchasing, payroll, audit, offline sync with count review, legal acceptance, the optional assistant and the owner console. Many rows in the table below say "Not yet ported" for routes whose backend equivalent now exists as a different route; the table is the legacy inventory, the generated route index in `API.md` is the current backend surface, and `docs/DATA_MODEL_MIGRATION.md` is the plan.

### Route inventory found in `frontend/server/index.js`

| Legacy route family | Existing responsibility | NestJS cutover status |
|---|---|---|
| `GET /api/health` | Liveness | Not yet ported |
| `/api/auth/login`, `/logout`, `/me`, `/change-password` | Legacy session authentication | New JWT login/register/me exist; no refresh/revocation/change-password parity |
| `/api/auth/view-as/*` | Admin support impersonation | Not ported; requires explicit audited design |
| `/api/auth/pin*` | PIN setup and verification | Not ported |
| `/api/users*` | Account administration and password reset | Partial membership management; invitations and reset not ported |
| `/api/license*` | License status and installation | Not ported |
| `/api/traccar*` | Fleet integration configuration and positions | Not ported |
| `/api/ledger*` | Journal listing, posting and reversal | Not ported; accounting schema/service required |
| `/api/stock*` | Inventory and stock movement | Not ported; inventory schema/service required |
| `/api/payroll*` | Payroll runs and validation | Not ported; country-specific payroll/tax model required |
| `/api/audit*` | Append-only audit and verification | Not ported; tamper-evident audit design required |
| `/api/db` | Legacy configuration snapshot read/write | Must be decomposed into domain APIs; do not port as a generic blob |
| `/api/ingest` | Document/data ingestion | Not ported; storage, parsing and authorization required |
| `/api/sales*` | Sales transaction endpoints | Not ported; sales schema and posting workflow required |
| `/api/entries*` | Business entries | Not ported; domain mapping required |
| `/api/approvals*` | Approval workflow and transitions | Not ported; workflow state machine required |
| `/api/settings/icons*` | Tenant UI settings | Not ported |
| `/api/auth/supabase*` | Legacy Supabase integration/configuration | Must be removed only after all callers and stored identities are migrated |

### Required domain modules before cutover

1. **Accounting:** chart of accounts, fiscal periods, journal headers/lines, posting validation, reversal, trial balance, ledger reports, idempotency.
2. **Inventory:** warehouses, stock items, stock balances, movement ledger, transfers, adjustments, costing method, valuation and concurrency controls.
3. **Sales and purchasing:** quotations/orders, invoices, credit notes, supplier bills, payments, allocations, tax snapshots, numbering sequences.
4. **Payroll:** employees, contracts, pay items, country-specific statutory rules, effective-dated tax tables, payroll runs, approvals and payslips. Legal rules require local professional validation.
5. **Approvals:** workflow definitions, transitions, separation of duties, immutable decision history and actor attribution.
6. **Audit:** append-only tenant audit events, integrity verification, retention and export controls.
7. **Files and integrations:** Supabase Storage adapter, signed upload/download URLs, malware/content checks, Traccar or other integration secrets stored server-side.
8. **Platform:** licensing/subscriptions, billing, notifications, email invitations, password recovery, refresh-token rotation, tenant lifecycle and support tooling.

### Cutover gates (all required)

- All UI calls have a documented NestJS endpoint and response contract.
- Data migration is repeatable, reconciled, and has a rollback plan.
- Every tenant-owned query is transaction-scoped with the verified JWT tenant ID.
- RLS is tested using the actual non-owner, non-superuser runtime database role.
- Authentication has refresh rotation/revocation, password reset, throttling, secure cookie/CSRF strategy, and account recovery.
- Role/permission matrix is enforced server-side for every write and sensitive read.
- Cross-tenant integration tests cover SELECT/INSERT/UPDATE/DELETE and foreign-key references.
- Country-specific tax/payroll rules are validated by qualified local reviewers before activation.
- Backup/restore, monitoring, audit retention, incident response and production deployment have been exercised.
- A staged migration/rollback has been tested against a production-like copy.

Until these gates pass, retain the legacy API and keep the NestJS endpoints opt-in for development/testing only.


---

## Production readiness status

This repository is an **incomplete migration foundation**, not a production-ready international ERP backend.

### Implemented in the current NestJS source

- Custom NestJS + Passport JWT authentication; Supabase Auth is not used by this API.
- JWT application claims: `userId`, `tenantId`, `role` (plus standard JWT timing claims).
- Membership and role revalidation in the JWT strategy.
- Tenant context helper using transaction-local PostgreSQL `set_config`.
- Initial tenant/country/branch, user/membership, customer, product, currency, tax configuration, exchange-rate and invoice schema foundations.
- Tenant-scoped branch, customer, product, user-membership and tenant-country endpoints.
- Starter seed data derived from the original app's African country registry.

### Not implemented or not verified

- Initial accounting journal, chart-of-accounts, warehouse/stock movement, draft invoice and effective-dated exchange-rate NestJS APIs are now present (Phase 7); these are not feature-complete replacements for the legacy domains. Payroll, purchasing, sales workflows, approvals, audit, licensing, integrations and document-ingestion NestJS modules remain outstanding.
- Email verification and ownership transfer. (Refresh-token rotation and revocation, password reset and login throttling exist; the email provider is not chosen yet.)
- Restricted-role end-to-end run: the three roles are templates in `prisma/roles/` and CI runs the end-to-end test on them, but it has not been seen green yet.
- Row-level security is applied and checked in CI (`test/sql/rls-isolation.sql`, `test/sql/real-roles.sql`); it is still applied from the template, not by a migration, by design.
- Supabase Storage service and secure file authorization.
- Full migration from the legacy session/authentication and data-store paths.
- Automated NestJS unit/integration tests and cross-tenant security tests.
- Successful Prisma validation, Prisma Client generation, NestJS TypeScript build, database migration or live Supabase test. The new Phase 7 modules and expanded schema have not been compiled or exercised against PostgreSQL.

### Environment verification recorded for this package

- Frontend build check: passed.
- Frontend JavaScript syntax/asset check: passed.
- Frontend tests: 166 passed, 6 failed (see "Frontend verification results" below).
- Backend dependency installation: timed out in this environment.
- Prisma CLI: unavailable because dependencies could not be installed.
- Backend compile: not verified; global TypeScript reports missing NestJS/Prisma dependencies and generated Prisma types.

Never apply RLS SQL or deploy the NestJS API to production based only on this scaffold. First complete the bootstrap access design, install dependencies, validate the Prisma schema, generate the client, compile, migrate a staging database, and run integration/security tests.


### Phase 9 payroll status (2026-12-01)

A tenant/branch-scoped payroll foundation is now present: employee records, payroll runs, earning/deduction/employer-contribution lines, reporting-currency FX snapshots, maker-checker approval, paid-state workflow, and transactional audit events. This is not statutory payroll compliance or payment execution. No African statutory rates are assumed. Country rule tables, validated tax/pension/social-insurance calculations, payslips, payroll-to-ledger posting, bank disbursement, and country-by-country legal review remain required.

The Prisma CLI/client and PostgreSQL are unavailable in the current build environment, so Prisma schema validation, client generation, database migration application, and integration tests remain unverified. The project currently lacks a complete baseline migration history; the new payroll SQL migration must not be deployed in isolation against a fresh database.


---

## AriesForge — remaining work and safe cutover plan

### Implemented in the current workpack

- Custom NestJS Passport/JWT auth foundation (not Supabase Auth).
- Tenant, country, branch, user membership, customer and product APIs.
- Role guard and verified-token tenant context.
- Tenant-scoped Prisma transaction helper.
- Effective-dated tenant FX-rate API; invoice and journal services resolve the
  FX rate on the server and snapshot it into the transaction.
- Initial chart of accounts and double-entry journal create/post endpoints.
- Initial warehouse, append-only stock movement and stock-on-hand endpoints.
- Draft invoice create/list endpoints with tenant/customer/branch/product checks.
- RLS and append-only ledger SQL deployment template.

### Not complete — do not treat this as a production ERP cutover

- Purchasing, supplier lifecycle, goods-received notes and supplier payments.
- Payroll employees, payroll runs, statutory deductions and per-country rules.
- Approval workflow/maker-checker and ownership transfer.
- Append-only application audit events in PostgreSQL and audit verification API.
- Complete accounting: fiscal periods, reversals, receivables/payables, payments,
  credit notes, bank reconciliation, financial statements and consolidation.
- Complete inventory: transfers as paired atomic operations, reservations,
  valuation/costing, lots/serials, stocktakes, returns and COGS posting.
- Invoice tax calculation, payments, status transitions, credit notes, PDF/email.
- Supabase Storage integration with tenant-scoped signed URLs and file metadata.
- Notifications, email verification, invitations, password recovery, refresh-token
  rotation/revocation, login throttling and MFA.
- Frontend screen-by-screen migration away from legacy auth/session/snapshot APIs.
- Production build and a rehearsal of the migration on a copy of real data.

### Required verification before deployment

From `backend/` after installing dependencies:

```sh
npm ci
npm run prisma:validate
npm run prisma:generate
npm run build
```

Then configure a disposable PostgreSQL/Supabase staging project and run:

```sh
npx prisma migrate dev --name international_erp_phase7
npm run prisma:seed
```

The identity/bootstrap split is done: login, registration and JWT membership revalidation use the separate
`ariesforge_auth` role (`prisma/roles/bootstrap-role.template.sql`), which has explicit policies on the tables it needs. Applying the RLS
template to a single shared restricted role would break authentication, so keep the three roles separate. Do not use Supabase
`service_role` as a shortcut for normal application traffic.

Run cross-tenant tests for every endpoint, including IDOR attempts, foreign-key
references to another tenant, tenant context reuse on pooled connections,
concurrent stock issues, journal balancing and posted-record immutability.
Only then can the frontend route be switched from the legacy backend, one domain
at a time, with rollback available.


### Phase 9 update

Payroll foundation routes and schema are documented in `API.md` (Phase 9, payroll). Continue with country-specific statutory rules, payroll payslips and accounting/bank integration only after jurisdictional rules are supplied and validated. Do not retire the legacy API until full NestJS endpoint parity and regression/security tests pass.


---

## Frontend migration boundary

The current HTML, CSS and JavaScript frontend is intentionally unchanged in this archive. Do not rewrite it to React for the MVP.

When migrating API calls, introduce one frontend API client that:

- sends requests to the NestJS `/api` base path;
- attaches the short-lived custom JWT as `Authorization: Bearer <token>`;
- does not send a trusted tenant ID in request payloads or query parameters;
- handles 401 by clearing local auth state and returning to login;
- never embeds `SUPABASE_SERVICE_ROLE_KEY`, database credentials or JWT signing secrets;
- keeps existing screens and business workflows while endpoints are migrated module by module.

Do not switch production traffic from the old backend until NestJS endpoint parity, tenant isolation, authorization and regression tests pass.


---

## Frontend verification results for this migration package

Command: `npm run verify` from `frontend/`.

- `npm run build:check`: passed.
- `npm run check:syntax`: passed; 24 asset references resolved and 26 script files checked.
- `npm test`: 172 tests total; 166 passed and 6 failed.

The six observed failures are existing legacy test/source-fixture mismatches:

1. `fixes.test.js`: partial snapshot expected HTTP 400 but received 200.
2. `fixes.test.js`: Admin `/api/db` projection did not include `db.users` as expected.
3. `fixes.test.js`: expected `frontend/data/db.json` fixture is absent.
4. `v282.test.js`: truncated snapshot expected HTTP 400 but received 200.
5. `v282.test.js`: demo snapshot fixture does not contain the expected `suppliers` collection.
6. `v282.test.js`: snapshot containing a PIN field expected HTTP 400 but received 200.

These tests were not silently changed or deleted to obtain a green result. Investigate the fixtures and legacy snapshot contract separately before cutover.


---

## Phase 21 deployment quick reference

See `../../docs/CHANGELOG.md` (Phase 21) for the full release procedure and limitations.

- Container: `Dockerfile` (multi-stage, non-root runtime)
- Compose: `compose.production.yml` (API published on host loopback only)
- nginx: `deploy/ariesforge-api.nginx.conf` (replace example domain and certificate paths)
- Health: `/api/health/live` and `/api/health/ready`
- Release gate: `npm run release:gate`

Never retire the legacy API or enable RLS solely because the deployment container starts. Require endpoint parity, cross-tenant isolation, backup/restore, browser regression, monitoring and rollback evidence first.
