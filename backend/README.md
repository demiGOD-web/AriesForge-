# AriesForge backend (NestJS + Prisma + PostgreSQL)

Multi-tenant API for the AriesForge bakery and confectionery ERP. One company = one tenant. Each tenant can run in
several countries and currencies, with branches, warehouses, outlets and bakeries.

**Status (December 2026).** The backend builds and runs as a real application on a real PostgreSQL 16 in CI: the whole
migration chain is applied, row-level security is checked with SQL, and an end-to-end test drives the live API
(two companies, isolation, token refresh, export, the owner console). It is the planned single source of truth, but
the web app does not use it yet and still runs on its own Node server (`../frontend/server/`). See
[`../docs/DATA_MODEL_MIGRATION.md`](../docs/DATA_MODEL_MIGRATION.md) for the plan and
[`docs/CUTOVER.md`](docs/CUTOVER.md) for the gates that must pass first.

## What is here

| Area | Routes | Notes |
|---|---|---|
| Sign-in and accounts | `/api/auth/*`, `/api/users` | JWT access token + rotating refresh token, password forgot/reset/change, admin-provisioned users, sessions can be revoked per user or per company |
| Company set-up | `/api/tenant/*`, `/api/branches` | Countries, branches, timezones, base and operating currencies |
| Master data | `/api/customers`, `/api/exchange-rates` | Tenant-scoped, role-checked |
| Items | `/api/products` | Raw materials and finished products (`kind`), unit, category, barcode, reorder levels; codes (MAT-001, PRD-001) issued by the server; sizes (`/api/products/:id/variants`) with their own price, cost and stock |
| Locations | `/api/inventory/warehouses` | Bakery, outlet, warehouse, QC warehouse or other; generated codes (BAK-01, OUT-01, WHS-01); one central warehouse; zones and wings |
| Recipes | `/api/recipes` | Product recipes (per size, with a base recipe), reusable sub-recipes such as icing, other cost per batch, batch cost |
| Sales at the till | `/api/tills`, `/api/till-sessions`, `/api/sales`, `/api/sale-returns`, `/api/tax-rates` | Tills, shifts with cash counts, sales with tax and change, returns, tax rates |
| Quality | `/api/quality/*` | Control points and checks, cold chain, calibration, weight specifications |
| CRM | `/api/crm/*` | Leads and pipeline, duplicate check, conversion to customers, follow-up tasks, interaction log |
| Fleet | `/api/fleet/*` | Vehicles and papers, routes, deliveries with proof of receipt, fuel approval, cost report |
| Shifts | `/api/shifts/*` | Roster, attendance, timesheets approved by a second person, attendance report |
| Maintenance | `/api/maintenance/*` | Equipment, planned services, breakdowns, job lifecycle, due planner, cost report |
| Receivables | `/api/receivables/*` | Credit limits, sales on account, customer payments, statements, ageing |
| Banking | `/api/banking/*` | Bank accounts, statement import, matching, booking bank charges, reconciliation |
| Accounting books | `/api/accounting/*` | Accounts, journals, standard chart and roles, posting run, reversal, closed periods, year-end close, trial balance, profit and loss, balance sheet |
| Procurement | `/api/procurement` | Suppliers (generated codes), purchase orders, approval by a second person, partial deliveries into lots, order-level match |
| Lots | `/api/lots` | Lots with expiry and quantity left (derived from the ledger), trace of every movement, hold / reject / release |
| Transfers | `/api/transfers` | Send (stock leaves), receive (child lots at the receiver), short-receipt discrepancies, cancel, resolve |
| Production | `/api/production` | Suggest from recipe, post a run (materials out, product in, one transaction), cost per unit, append-only |
| Numbering | `/api/numbering` | The company's document number series (prefix, padding, next number). Numbers are issued by the server inside the document's own transaction: unique and gap-free |
| Accounting | `/api/accounting/*` | Chart of accounts, balanced journals, one-way draft to posted, immutable once posted |
| Inventory | `/api/inventory/*` | Append-only stock movement ledger; stock on hand per location, item and size |
| Sales and purchasing | `/api/invoices`, `/api/procurement/*` | Draft invoices with FX snapshots; suppliers and purchase orders with approval and receipt |
| Payroll | `/api/payroll/*` | Employees and draft, approved, paid runs. No statutory tax rates are built in |
| Audit | `/api/audit` | Append-only, tenant-scoped |
| Offline sync | `/api/sync/*` | Push and pull for the desktop and mobile apps, stock-count review, count sheets, per-person access and review limits |
| Legal | `/api/legal/*` | Terms, Privacy and DPA versions and recorded acceptance |
| In-app assistant | `/api/assistant/*` | Optional. Off until `ANTHROPIC_API_KEY` is set |
| Owner console (vendor) | `/api/platform/*` | Separate login (password + authenticator code), separate token secret and database role. Companies, licences, suspend and reactivate, sign people out, lock people, delete and restore a company, legal versions, audit, optional admin assistant |
| Company export | `GET /api/tenant/export` | Owner only, rate limited. The company's own data as NDJSON, without secrets |
| Health | `/api/health/live`, `/ready` | |

The full, always-current list of routes (generated from the code) is the **Route index** at the top of
[`docs/API.md`](docs/API.md). Behaviour notes for each area follow it.

By design the vendor console cannot read a customer's financial data and there is no "log in as customer" feature.
Customers get their data out through the owner export.

## Architecture rules

- Tenant identity comes only from the verified token. `JwtStrategy` re-checks the active membership, the role, the
  company state (not deleted or cancelled) and the sign-out cut-off on every request. Locked people and people whose
  sessions were revoked are refused immediately.
- Tenant data is read and written through `TenantPrismaService.run(tenantId, ...)`, which sets `app.tenant_id` for
  the transaction. Every query also carries an explicit `tenantId` filter (defence in depth).
- Three database roles, three connection strings: `DATABASE_URL` (tenant traffic), `AUTH_DATABASE_URL` (sign-in and
  registration, before a tenant is known), `PLATFORM_DATABASE_URL` (owner console). In production none may share a
  credential. Role templates: `prisma/roles/` and [`docs/SECURITY.md`](docs/SECURITY.md).
- Money and quantities are decimals. Documents keep the exchange rate used when they were created and are never
  re-priced with today's rate.
- Ledgers are protected in the database as well as in code: triggers make journals, stock movements, audit logs,
  the sync log and legal acceptances append-only (migrations 0010 to 0015).
- Supabase is only a PostgreSQL host and private file storage. It is not used for sign-in.

## Start locally

```bash
cd backend
cp .env.example .env          # fill DATABASE_URL, DIRECT_URL, JWT_SECRET (see the comments in the file)
npm install
npx prisma validate && npx prisma generate
npx prisma migrate deploy     # applies 0000_baseline and 0010 to 0015 to an empty database
npm run prisma:seed           # countries and currencies
npm run start:dev
```

Production build and start: `npm run build:clean && npm run start:prod` (the build writes `dist/main.js`;
`tsconfig.build.json` limits it to `src/`).

Creating the first owner-console login: `npm run platform:create-admin -- you@example.com "Your Name"`
(needs `PLATFORM_DATABASE_URL` and `PLATFORM_JWT_SECRET`).

Public sign-up is off unless `ENABLE_PUBLIC_REGISTRATION=true`.

**Seed data.** The seed contains 249 countries and 153 currencies (ISO 3166 and 4217, names from Unicode CLDR). The 54 African
countries keep the dial code and VAT reference rate imported from the legacy app; for every other country those two are
empty until the company enters them (a wrong rate is worse than none). VAT values in the seed are reference defaults, not
current legal rates. `test/seeds.test.cjs` checks that every country's currency exists. Existing databases pick up the new rows by re-running `npm run seed` (it only adds and refreshes names and currencies).

## Tests

| Command | What it covers | Needs a database |
|---|---|---|
| `npm run test:all` | All unit and behaviour suites (security, deployment, migration chain, platform, assistant, sync, API-doc index) with the database stubbed | No |
| `npm run test:docs` | Fails if the route index in `docs/API.md` is out of date (`node scripts/list-routes.cjs --write` fixes it) | No |
| `test/sql/rls-isolation.sql` | 13 checks on a real PostgreSQL: every tenant table has forced RLS, one company cannot see another, a role modelled on the owner-console grants cannot read password hashes or business data | Yes |
| `test/e2e/api.e2e.mjs` | The running API end to end, including locations, items with sizes, size-aware stock, number series, recipes and production (with a rollback check) | Yes |
| `test/lots-transfers.test.cjs` | Lot rules, first-expiry-first-out, transfer send / receive / short / cancel / resolve, route guards | No |
| `test/sql/lot-guards.sql` | 27 checks that lot and transfer rules hold inside the database | Yes |
| `test/sales.test.cjs` | Till maths (tax, change, refunds, expected cash), sales, retries, discounts by role, returns, closing counts | No |
| `test/accounting.test.cjs` | Posting maths (sessions, refunds, drawer differences, receipts, year-end), account-role rules, lock-date permissions, idempotent posting | No |
| `test/procurement.test.cjs` | Partial deliveries, lots from suppliers, over-receipt, cancel / close, match, role limits | No |
| `test/sql/purchasing-guards.sql` | 13 checks that purchasing rules hold inside the database | Yes |
| `test/sql/sales-guards.sql` | 51 checks that till, sale and return rules hold inside the database | Yes |
| `test/sql/real-roles.sql` | 26 checks on the real `prisma/roles/` templates: what each of the three database roles can and cannot do | Yes |
| `test/seeds.test.cjs` | Country and currency seed lists are complete and consistent | No |
| `test/sql/production-guards.sql` | 18 checks that recipe rules and immutable production runs hold inside the database | Yes |
| `test/e2e/numbering-concurrency.mjs` | 80 parallel requests (with rollbacks) get unique, gap-free numbers per company | Yes |

CI (`.github/workflows/backend-ci.yml`) runs all of them on every push: validate, generate, `test:all`, build,
baseline check, `migrate deploy` on an empty database, the RLS SQL, the end-to-end test, and a check that the
migrations match `schema.prisma`.

**Not yet tested:** running the API itself as the restricted, non-superuser database roles. The SQL checks prove the
policies and the grant model using throwaway roles; the end-to-end test connects with one CI user. The real role templates in `prisma/roles/` have not been run in CI. Do that before production.

## Known gaps

- Production cannot be reversed, and the web app's recipe "parts" (by batter weight or percentage) are not ported.
- Purchase orders, invoices and stock counts do not carry a size yet. A stock count for an item that has sizes is refused.
- Only items and locations use the number series so far; other documents join as their steps are built.
- The web app is not connected to this backend yet (see the migration plan).
- Maintenance and staff shifts exist in the web
  app only. The tables and routes for them are part of the migration plan.
- No email provider is wired in; password-reset delivery uses a configurable HTTPS adapter
  (`PASSWORD_RESET_DELIVERY_URL`).
- Process-local rate limiting. Use shared storage (for example Redis) behind more than one instance.
- Payroll has no country tax tables; invoicing has no tax engine, credit notes or payment allocation yet.

## More

- [`docs/API.md`](docs/API.md): route index and behaviour notes
- [`docs/SECURITY.md`](docs/SECURITY.md): roles, isolation, owner console, export, deletion
- [`docs/CUTOVER.md`](docs/CUTOVER.md): legacy route inventory and cutover gates
- [`docs/IN_APP_ASSISTANT.md`](docs/IN_APP_ASSISTANT.md): the optional assistant
- [`prisma/migrations/README.md`](prisma/migrations/README.md): the migration chain
- [`prisma/security/rls-template/README.md`](prisma/security/rls-template/README.md): row-level security
