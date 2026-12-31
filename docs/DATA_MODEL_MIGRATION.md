# Moving the web app's data into the NestJS backend

**Decision (owner):** one data home. The Postgres backend becomes the single source of truth and the web app becomes a
client of it. The cutover is one switch, made only when every gate below is green.

**Why this is written down first:** the web app keeps the whole company in one JSON document (`/api/db`, about 114 keys,
roughly 60 real collections) and the screens read and write it directly in memory. The backend has typed tables for
about half of those areas. Nothing joins the two. This file is the map and the plan.

## Status key
EXISTS = backend table and API cover it. PARTIAL = table exists but fields or behaviour are missing. MISSING = nothing yet.

## Domain map

| Domain | Web app collections | Backend today | Gap to close |
|---|---|---|---|
| Company, countries, tax, currency | `setup`, `tax`, `fx`, `fin` | Tenant, TenantCountry, TaxConfiguration, ExchangeRate, Currency | PARTIAL: per-country tax and FX settings shape |
| Locations | `locations` (bakery, outlet, warehouse, QC) | Branch, Warehouse | DONE in step 1: type (bakery, outlet, warehouse, QC warehouse, other), generated code, central flag, zones, wings, active. Who may count where already existed (MembershipLocation) |
| People and access | `users`, `staff`, `hr` | User, TenantMembership, Employee | PARTIAL: job roles, PIN, per-screen permissions |
| Items | `products`, `materials` | Product | DONE in step 1: material or product kind, unit, category, wing, barcode, shelf life, minimum level, reorder quantity, **variants (sizes)** with their own price, cost and stock. Still open: managed unit list, price lists per size |
| Recipes | `recipes` | none | MISSING: Recipe, RecipeLine (batch qty, other cost, per variant) |
| Stock | `stock`, `stockLog`, `stockTransfers`, `adjustments`, `reasons`, `lots` | Warehouse, StockMovement (ledger), count system | PARTIAL: transfers as paired movements, reasons, lots with batch and expiry |
| Production | `runs`, `mruns`, `finishedBatches`, `workOrders`, `productSpecs` | none | MISSING: ProductionRun, consumption and output postings |
| Purchasing | `suppliers`, `pos`, `grns`, `bills`, `returns`, `requests` | Supplier, PurchaseOrder(+Item), SupplierInvoice, SupplierPayment | PARTIAL: goods received notes, supplier returns, requisitions |
| Sales | `customers`, `sales`, `invoices`, `soDocs`, `priceLists`, `promos`, `receipts`, `deposits`, `cashCounts`, `openCash`, `shifts` | Customer, Invoice(+Item) | PARTIAL: POS sales, orders and delivery notes, price lists, promotions, cash sessions |
| CRM | `crmLeads`, `crmTasks`, `crmActivities` | `CrmLead`, `CrmTask`, `CrmActivity` | DONE (step 7 part 2) |
| Accounting | `accounts`, `journals`, `fixedAssets`, `landed`, `budgets`, `bankRecs` | Account, JournalEntry(+Line), BankAccount, BankTransaction | PARTIAL: fixed assets, landed cost, budgets, reconciliations |
| Payroll and shifts | `payruns`, `shifts` | PayrollRun(+Line), Shift, Timesheet | PARTIAL: payroll runs, rosters, attendance and timesheets done (step 7 part 5); leave and shift swaps not built |
| Quality and food safety | `qualityCases`, `ccp*`, `temp*`, `instruments`, `calibrations`, `findings` | none | MISSING |
| Fleet and logistics | `vehicles`, `routes`, `deliveries`, `fuelLogs` | `Vehicle`, `Route`(+`RouteStop`), `Delivery`(+`DeliveryStop`), `FuelLog` | DONE (step 7 part 3); fuel is not posted to the ledger yet |
| Maintenance | `equipment`, `workOrders` | `Equipment`, `WorkOrder` | DONE (step 7 part 4) |
| Approvals and audit | `entries`, approvals | ApprovalRequest, AuditLog | PARTIAL: map `entries` types onto approval kinds |
| Document numbering | every `*Seq` counter | none | DONE in step 1: `DocumentSequence`, 29 series with the web app's prefixes (plus `TSN-` for till sessions), gap-free, proven under parallel load on real PostgreSQL. Not yet used by documents other than items and locations |

## How the web app moves without rewriting 28,000 lines
Screens read `AFState.db` synchronously. Rewriting every screen to await API calls would be the real cost and the real
risk. Instead:

1. **Data adapter.** On sign-in the app loads each domain from the backend into `AFState.db` (same shapes the screens
   already expect). Reads stay synchronous and local.
2. **Write-through.** Every change goes to the backend first as a typed call; the in-memory copy is updated only when the
   backend accepts it. Numbering, stock balances and approvals are decided by the server, never by the browser.
3. **No second copy.** The Node server stops owning company data. It keeps serving static files and the licence
   check, and nothing else.
4. **Offline.** The desktop app already queues and syncs. The web app shows read-only data when the backend can not be
   reached; it does not invent a second source of truth.

## Cutover gates (all required)
1. Every domain above is EXISTS, or deliberately dropped by the owner.
2. A parity test per domain: the same scenario run through the old and the new path gives the same balances, totals and
   document numbers.
3. A migration tool turns an existing company's JSON document into backend rows (idempotent, reports what it skipped).
4. End-to-end run on a real Postgres with the web app, desktop app and billing service together.
5. Backups and a tested restore for the production database.
6. Rollback plan: the old server and data stay untouched until the owner signs off.

## Step 1 status (December 2026): foundations built

Built and tested: locations, document numbering, item kinds and sizes. Decisions:

- **Numbering** is a counter row per company and document kind, bumped in the same transaction as the document.
  Considered: PostgreSQL `SEQUENCE` objects (can skip numbers after a rollback and need one object per company and
  kind), and a table lock or `max()+1` (blocks everyone). The counter-row method is what Odoo's "no gap" option and
  ERPNext's naming series do. No dependency was added.
- **Locations stay in the existing `Warehouse` table** (with a type), so stock, counting and access rights keep working.
  The web app's "location" maps to a `Warehouse`; a head-office branch is used unless a branch is given.
- **Items stay in the `Product` table** with a `kind`, so invoices, purchase orders and stock keep working. Sizes are a
  new `ProductVariant` table; stock movements carry an optional `variantId`, and stock is counted per size.
- Not done yet in step 1: purchase orders, invoices and counts do not carry a size. A count for an item with sizes is
  refused until counting by size exists. Deactivating a location with stock in it is not blocked yet.
- Existing databases need the step-1 columns and tables added by hand (listed in `backend/prisma/migrations/README.md`).

## Step 2 status (December 2026): recipes and production built

- A recipe is a `Recipe` with `RecipeLine`s; a reusable part (icing, batter) is the same table with kind `SUB_RECIPE`, used
  as one line in other recipes. A size can have its own recipe; a recipe with no size is the base for the rest.
- A production run posts through the same `StockLedgerService` as manual movements, in one transaction, and is append-only
  (database triggers, migration 0016). Cost is standard cost (item cost price) plus the recipe's other cost.
- Considered and not copied: Odoo/ERPNext style routings, work centres and multi-step operations. The bakeries' recipes are
  single-step, so "batch + other cost" matches how the web app already costs them.
- Left for later steps: lots and expiry on consumption (step 3), reversing a run, recipe parts by batter weight or
  percentage, draft or planned runs, and posting to the accounting ledger (accounting step).
- Existing databases need the 0016 triggers and the four new tables added by hand (see `backend/prisma/migrations/README.md`).

## Step 3 status (December 2026): lots, expiry and transfers built

- A lot (`StockLot`) is a batch of one item and size at one place. Its quantity is derived from the ledger (movements carry
  `lotId`), never stored, so there is no counter that can drift. Compared with Odoo's lots and removal strategies
  (FEFO, expiration dates) and ERPNext batches: same first-expiry-first-out idea and the same "expired stock is not
  offered" rule; we keep lot quantity derived and make quality (hold, reject) a first-class state, as the web app does.
- Tracking is per item (`tracksLots`), off by default, and cannot be switched once stock history exists.
- Transfers send (stock leaves the sender) then receive (stock enters the receiver as child lots). A short receipt stays an
  open discrepancy until resolved. Guards are in migration 0017 (triggers only).
- Left for later: counting by lot, reserving lots for orders, separation of duties between sender and receiver, lot
  cost layers, supplier tables (lots hold supplier name and lot text for now) and purchase-order links (purchasing step).
- Existing databases need the 0017 triggers, the new columns (`Product.tracksLots`, `StockMovement.lotId`) and four new
  tables added by hand (see `backend/prisma/migrations/README.md`).

## Step 4 status (December 2026): purchasing built

- Suppliers have generated codes and payment terms; orders get generated numbers; lines can carry a size.
- Goods receipts (`GoodsReceipt`, `GoodsReceiptLine`) replace the one-shot "receive everything": partial deliveries, each posting stock through the
  ledger, lots carrying supplier code, supplier lot and expiry (this closes the "suppliers table comes later" gap from step 3).
- Order-level three-way view (ordered, received, billed). Guards in migration 0018 (triggers only).
- Left for later: tolerances, supplier returns, landed costs, line-level bill matching, approval levels by amount.
- Existing databases need the new columns (`Supplier.code`, `Supplier.paymentTermsDays`, `PurchaseOrderItem.variantId`), two tables and the 0018 triggers added by hand.

## Step 5 status (December 2026): sales at the till built

- Tills, till sessions (float, cash in/out, count per payment method with the difference kept), sales with tax and change, returns with restock or write-off.
- Tax rates can now be set up (`/api/tax-rates`, percent); items carry `salesTaxCode`.
- Safe against retries (`clientRef`), cash-drawer maths proven by the database itself (migration 0019, triggers only).
- Left for later: accounting journals (step 6), customer credit, vouchers, price lists and promotions, offline queue, receipt printing.
- Existing databases need 9 new tables, 4 enums, `Product.salesTaxCode` and the 0019 triggers added by hand.

## Step 6 status (December 2026): accounting built

- Account roles, a standard chart, a posting run for till sessions and goods receipts (one journal per document, idempotent), reversals, a lock date enforced by the database, year-end close, and trial balance / profit and loss / balance sheet.
- Migration 0020 adds triggers only; the new tables and columns are in the baseline.
- Stage A (done): supplier bills and payments, payroll, stock write-offs and adjustments, production overhead and a variance report now post too (migration 0021).
- Stage B (done): bank accounts, statement import, matching, booking bank charges, reconciliation (migration 0022).
- Stage C (done): customer credit limits, sales on account, credit notes, customer payments, statements and ageing (migration 0023).
- Left for later: foreign-currency bank accounts and customer credit, bad-debt write-offs, tax returns.

## Step 7 status (December 2026)

- Part 1 (done): quality and food safety registers (migration 0024): control points and checks, cold chain, calibration, product weight specifications. Complaints, recalls and supplier quality are not built.
- Part 2 (done): CRM (migration 0025): leads, tasks, interaction log, conversion to customers, pipeline report.
- Part 3 (done): fleet and logistics (migration 0026): vehicles, routes, deliveries with proof of receipt, fuel with approval, cost report.
- Part 4 (done): maintenance (migration 0027): equipment, planned services and breakdowns, service clock, cost report. Job cost is not posted to the ledger.
- Part 5 (done): staff shifts (migration 0028): roster, attendance, timesheets approved by a second person. Not built: leave requests, shift swaps, feeding timesheets into payroll runs.
- Step 7 is complete.
- Migration tool stages 1 and 2 (master data, recipes, opening stock) are built: see `docs/LEGACY_IMPORT.md`. Next stages: opening balances, accounts, open documents, number series; then parity tests and the data adapter.
- Existing databases need 4 `JournalEntry` columns, 2 tables, 1 enum and the 0020 triggers added by hand.

## Build order
1. Foundations: locations, document sequences, item kinds and variants, units. 2. Recipes and production.
3. Stock, lots, transfers, reasons. 4. Purchasing completion. 5. Sales, POS, cash sessions, price lists.
6. Accounting completion. 7. CRM, quality, fleet, maintenance, shifts. 8. Data adapter in the web app.
9. Migration tool and parity tests. 10. Cutover.

## Risks to watch
- A single switch means nothing in the web app can be used from the backend until step 8 is done; test continuously against
  the parity suite, not at the end.
- The backend has only been tested with stubbed databases and CI so far; step 4 of the gates is where surprises appear.
- Payroll, tax and legal rules are country specific and need professional review before any customer relies on them.
- Migration tool stage 3 (done): open supplier bills and the opening journal; see docs/LEGACY_IMPORT.md.
