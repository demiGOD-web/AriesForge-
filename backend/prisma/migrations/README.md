# Migration chain

`schema.prisma` is the authoritative schema. The executable chain is:

| Folder | Role |
| --- | --- |
| `0000_baseline` | Creates every table and enum in `schema.prisma`, including the Platform* tables, `TenantEdition`, the assistant tables and `AssistantJournalProposal`. **Hand-patched, not Prisma-generated** (no Prisma CLI was available when it was written). CI proves it matches `schema.prisma` (`migrate diff --exit-code`). New columns are patched into it by hand and into `schema.prisma` together, as long as no live database exists; once one does, add real migrations instead. |
| `0010_payroll_integrity_guards` | Additive triggers only (payroll state machine, non-draft line guard, append-only AuditLog). Contains no `CREATE TABLE`. |
| `0011_ledger_immutability_guards` | Additive triggers only: journal/journal-line immutability with a database-side balance check on posting, append-only stock movements, TRUNCATE guards. Contains no `CREATE TABLE`. |
| `0012_platform_audit_guards` | Additive trigger only: append-only `PlatformAuditLog`. Requires the Platform tables from the baseline. |
| `0013_legal_acceptance_guards` | Additive triggers only: published legal document versions are immutable (only `isActive` may change) and `LegalAcceptance` is append-only. The two tables themselves are in the baseline. |
| `0014_sync_log_guards` | Additive triggers only: `SyncChange` (the offline sync log) cannot be edited or truncated, and `SyncCounter` can only go up. The two tables and the two enums are in the baseline. |
| `0015_sync_review_guards` | Additive triggers only: a manager's decision on a synced stock count (`SyncCountReview`) cannot be edited or truncated. The table and its enum are in the baseline. |

## Why some older migrations are not in the chain

The old `0011_refresh_tokens`, `0012_password_reset_tokens` and
`0013_supplier_ap_bank_reconciliation` migrations (not the current 0011 to 0013 above) create tables that a baseline
generated from the current schema already contains. Running them after the
baseline fails with "relation already exists". They were moved, unchanged, to
`prisma/docs/superseded-by-baseline/` for reference. **Do not move them back.**

Rule enforced by `npm run test:migrations` and `scripts/generate-baseline.sh`:
no migration other than `0000_baseline` may contain `CREATE TABLE` or
`CREATE TYPE`. Future schema changes must be generated with
`prisma migrate dev --name <change>` so they sort after `0015`.

## Generate and rehearse the baseline

Needs dependencies installed (`npm install`) and a throwaway PostgreSQL database.

```bash
npm run prisma:validate
npm run prisma:baseline          # writes prisma/migrations/0000_baseline/migration.sql
# Rehearse on an EMPTY disposable database (DIRECT_URL must point at it):
npx prisma migrate deploy
# Confirm migrations and schema.prisma agree (needs a shadow database):
npx prisma migrate diff --from-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code
```

`--exit-code` returns 2 when they differ. CI runs the same steps (see
`.github/workflows/backend-ci.yml`) on every push.

### If a database was already created another way (`db push`, SQL by hand)

Do not run the baseline against it. Mark it as already applied instead:

```bash
npx prisma migrate resolve --applied 0000_baseline
npx prisma migrate deploy        # applies 0010 to 0015
```

Verify the schema first with `migrate diff` against that database.

## Deployment requirements

- `DATABASE_URL` is the pooled runtime connection string.
- `DIRECT_URL` is the direct PostgreSQL connection string used by migrations.
- Migration credentials and runtime credentials must be separate.
- Row-level security is **not** part of the migrations. Apply `prisma/security/rls-template/tenant_policies.sql` separately (see its README); CI does this and checks the result.
- Three roles: runtime, auth/bootstrap, platform. Templates are in `prisma/roles/` and `docs/SECURITY.md`.
- Never use the Supabase `service_role` key as the normal application database credential.

**Current status:** the full chain (`0000_baseline`, `0010` to `0015`) applies cleanly to an empty PostgreSQL 16 in CI,
and `prisma migrate diff` reports no difference from `schema.prisma`. The same CI run then applies the RLS template and
runs the SQL isolation checks and the end-to-end API test.

**Upgrading a database created before December 2026.** The baseline is not re-run on existing databases. Add these
columns by hand (fresh databases already have them): `Tenant.sessionsRevokedAt`, `Tenant.deletedAt`,
`Tenant.deletedReason`, `TenantMembership.lockedAt`, `TenantMembership.lockedReason`,
`TenantMembership.sessionsRevokedAt` (all nullable timestamps/text), and re-run the owner-console grants in
`docs/SECURITY.md`.

**Step 1 additions (December 2026), also only in the baseline.** A database created before this needs, by hand:
types `ItemKind` (`MATERIAL`, `PRODUCT`) and `LocationType` (`BAKERY`, `OUTLET`, `WAREHOUSE`, `QC_WAREHOUSE`, `OTHER`);
`Product`: `kind` (default `PRODUCT`), `unit` (default `each`), `category`, `wing`, `barcode`, `shelfLifeDays`,
`minLevel` and `reorderQty` (default 0), a unique index on (`tenantId`,`barcode`) and an index on (`tenantId`,`kind`);
`Warehouse`: `type` (default `WAREHOUSE`), `isCentral` (default false), `zones` and `wings` (`TEXT[]`);
`StockMovement.variantId` with its foreign key; new tables `ProductVariant` and `DocumentSequence` with the indexes and
foreign keys shown in the baseline. Then add both new tables to row-level security by re-running the RLS template.
Copy the exact statements from `0000_baseline/migration.sql`.

**Step 2 additions (December 2026).** The baseline now also creates enum `RecipeKind` and tables `Recipe`, `RecipeLine`,
`ProductionRun` and `ProductionRunLine` (with their indexes and foreign keys). `0016_production_guards` adds triggers only:
recipe and line validation, and no edits or truncation of production runs. A database created before this needs the
baseline's new statements copied in by hand, then `0016` applied, then the RLS template re-run.

**Step 3 additions (December 2026).** The baseline now also creates enums `LotQuality`, `LotSource`, `TransferStatus`,
`DiscrepancyStatus`, `DiscrepancyResolution`; columns `Product.tracksLots` and `StockMovement.lotId`; and tables `StockLot`,
`StockTransfer`, `StockTransferLine`, `StockTransferLot`. `0017_lot_transfer_guards` adds triggers only (a movement must match
its lot's item, size and place; a lot-tracked item can only move through a lot; lots keep their identity; transfers only move
forward; received quantities are set once). A database created before this needs the baseline's new statements copied in by
hand, then `0017` applied, then the RLS template re-run.

**Step 4 additions (December 2026).** The baseline also has `Supplier.code` (unique per company, empty allowed) and `Supplier.paymentTermsDays`,
`PurchaseOrderItem.variantId` and a unique `(tenantId, id)` on `PurchaseOrderItem`, and tables `GoodsReceipt` and `GoodsReceiptLine`.
`0018_purchasing_guards` adds triggers only (order lines are fixed except the received quantity, which only rises and never passes the ordered
quantity; receipts cannot be edited; a delivery can never take a line past what was ordered; a finished or cancelled order stays so).
A database created earlier needs the baseline's new statements copied in by hand, then `0018` applied, then the RLS template re-run.

**Step 5 additions (December 2026).** The baseline also has enums `PaymentMethod`, `TillSessionStatus`, `CashMovementKind`, `ReturnDisposition`; the column
`Product.salesTaxCode`; and tables `Till`, `TillSession`, `TillSessionCount`, `TillCashMovement`, `Sale`, `SaleLine`, `SalePayment`, `SaleReturn`, `SaleReturnLine`.
`0019_sales_guards` adds triggers only (one open session per till, closed sessions are final, sales and their lines and payments balance at the end of the transaction,
sales, returns and counts are never edited, returns cannot pass what was sold, a count's expected amount must equal what the records add up to).
A database created earlier needs the baseline's new statements copied in by hand, then `0019` applied, then the RLS template re-run.

**Step 6 additions (December 2026).** The baseline also has enum `AccountRole`; the `JournalEntry` columns `sourceType`, `sourceId`, `isClosing`, `reversalOfId` (with two unique keys and a self-reference); and tables `AccountMapping` and `AccountingSetting`.
`0020_accounting_guards` adds triggers only (a role can only point at the right kind of active account; a journal made from a document needs that document, and a till session must be closed; posting is refused on or before the lock date; a reversal must cancel its original exactly and the original can be marked reversed only once it has one; a closing journal touches only revenue, expense and equity).
A database created earlier needs the baseline's new statements copied in by hand, then `0020` applied, then the RLS template re-run.

**0021_accounting_sources.** Replaces the two functions from 0020 so the new account roles and source documents are known (supplier bill, supplier payment, payroll run, payroll payment, stock movement, production run), and adds triggers for supplier bills (totals add up, no payment beyond the total, an approved bill is frozen, approver differs from the person who entered it) and supplier payments (append-only). The new enum values are in the baseline. Existing databases: add the ten `AccountRole` values by hand, then apply 0021.

**0022_bank_reconciliation.** Triggers for bank accounts (an active asset account in the base currency), statement lines (never edited; a match must agree with a posted journal in amount; reconciled lines are final) and reconciliations (must balance, no unmatched lines up to the date, only forward in date, never changed). The table `BankReconciliation` and column `BankTransaction.reconciliationId` are in the baseline.

**0023_customer_credit.** Triggers and one function (`customer_account_balance`) for customer credit: a sale on account needs a customer with a credit limit, the exact amount, the base currency and room under the limit; a credit note cannot exceed what was put on the account; sales on account are never counted at the till; customer payments are above zero, in base currency, never more than owed, never edited or deleted (only voided once). Adds `CUSTOMER_PAYMENT` as a journal source. The `ACCOUNT` value of `PaymentMethod`, the column `Customer.creditLimit` and the table `CustomerPayment` are in the baseline. On an existing database add them first (`ALTER TYPE "PaymentMethod" ADD VALUE 'ACCOUNT'` must be committed before the file is run).

**0024_quality_food_safety.** Triggers and functions for food-safety records: pass or fail follows from the stored limit, a failure or excursion carries the action taken, a failure is verified once by someone other than its recorder, an excursion is resolved once, calibrations and specifications are append-only, retired instruments stay retired. The seven tables (`CcpPoint`, `CcpCheck`, `ColdUnit`, `TempLog`, `Instrument`, `Calibration`, `ProductSpec`) and eight enums are in the baseline; add them by hand to an existing database first.


**0025_crm.** Triggers and functions for customer relations: a lead starts open, is won only with a customer (and then never changes stage), is lost only with a reason, and a lost lead cannot jump to won; a task starts open, points at an existing lead or customer, and a finished task is final; interaction entries are append-only, never future-dated, and point at an existing lead or customer; nothing is deleted. Function `crm_entity_exists`.

**0026_fleet.** Triggers and functions for fleet and logistics: plates stored upper case without spaces, no retiring a vehicle that is out; routes never stop where they start; a delivery moves planned, ready, out, completed (or cancelled with a reason before any stop is decided), goes out only with a vehicle and driver whose papers are in date and who are not already out, and completes only when every stop is decided; stops are fixed at creation and decided once with proof of receipt or a reason; a stop's stock transfer must match; fuel entries are never edited, keep the odometer in date order, and are decided once by someone else; nothing is deleted.

**0027_maintenance.** Triggers and functions for maintenance: equipment needs a name, type and interval of 1 to 3650 days; the last service date cannot be in the future, move back or be cleared; the code never changes; equipment with live jobs cannot be retired. Jobs start open, move only open → in progress → done or cancelled, final jobs are frozen, one planned service may be open per machine (advisory lock), jobs need active equipment, cost is non-negative and only on done jobs. Finishing a planned job moves the equipment service date forward. No deletes or truncates (tenant removal excepted).

**0028_shifts.** Triggers and functions for staff shifts: a shift is 30 minutes to 16 hours, starts within the day, belongs to an active person between hire date and last working day, and cannot overlap another of the same person (checked under a lock, across midnight). Late minutes only go with a late arrival; overtime and clock times only with someone who came in; marking needs who and when and cannot be done for a day more than a day ahead; a mark cannot be taken back and a marked shift cannot move or be removed. Timesheets are totalled by the database from the shifts, need every shift marked, cannot overlap an open or approved one, are decided once by someone other than the submitter, and lock their shifts while submitted or approved. No deletes or truncates of timesheets.

**0030_supplier_batch_code_reuse.** Adds a per-supplier setting for vendors that legitimately reuse printed batch codes. Receiving still normalizes supplier batch codes and material identity; for ordinary suppliers a previously received code with a different expiry is rejected, while configured reuse is accepted with an audit-visible response warning.

**Rejections.** The baseline now also creates table `Rejection` (with its indexes, checks and foreign keys). On an existing database, copy those statements from the end of `0000_baseline/migration.sql`, then re-run the RLS template.

**Production yield.** `ProductionRun` gained `plannedQty` (nullable) and `rejectedQty` (default 0) in the baseline. Add both by hand to an existing database.

**Production departments.** The baseline also creates table `ProductionDepartment`. On an existing database, copy its statements from the end of `0000_baseline/migration.sql`, then re-run the RLS template and role files.
