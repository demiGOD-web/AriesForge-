-- REVIEWED TEMPLATE ONLY. Apply only after the runtime DB role and auth
-- bootstrap path have been separated as described in README.md.
-- Every tenant-scoped operation must set app.tenant_id transaction-locally.

CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ProductionDepartment',
    'TenantCountry','Branch','TenantMembership','Product','Customer',
    'ExchangeRate','TaxConfiguration','Invoice','InvoiceItem',
    'Account','JournalEntry','JournalLine','Warehouse','StockMovement',
    'Supplier','PurchaseOrder','PurchaseOrderItem','ApprovalRequest','AuditLog',
    'Employee','PayrollRun','PayrollLine','TenantAiUsage',
    'SupplierInvoice','SupplierPayment','BankAccount','BankTransaction','AssistantJournalProposal','SyncChange','SyncCounter','SyncCountReview','MembershipLocation','CountPolicy','CountSheet','CountSheetLine','ProductVariant','DocumentSequence','Recipe','RecipeLine','ProductionPlan','ProductionRun','ProductionRunLine','StockLot','StockTransfer','StockTransferLine','StockTransferLot','GoodsReceipt','GoodsReceiptLine','Till','TillSession','TillSessionCount','TillCashMovement','Sale','SaleLine','SalePayment','SaleReturn','SaleReturnLine','AccountMapping','AccountingSetting','BankReconciliation','CustomerPayment','CcpPoint','CcpCheck','ColdUnit','TempLog','Instrument','Calibration','ProductSpec','CrmLead','CrmTask','CrmActivity','Vehicle','Route','RouteStop','Delivery','DeliveryStop','FuelLog','Equipment','WorkOrder','Shift','Timesheet','Rejection'
  ] LOOP
    IF to_regclass(format('%I', t)) IS NULL THEN
      RAISE EXCEPTION 'Expected tenant table % is missing; apply the complete baseline first', t;
    END IF;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id())',
      t
    );
  END LOOP;
END $$;

-- Tenant has `id`, not `tenantId`.
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Tenant" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Tenant";
CREATE POLICY tenant_isolation ON "Tenant"
  USING (id = app_current_tenant_id())
  WITH CHECK (id = app_current_tenant_id());

-- RefreshToken has a tenantId column but is deliberately NOT in the list above: login and
-- refresh read/write it before any tenant context exists (bootstrap role only). A tenant
-- policy on it would break authentication. PasswordResetToken has no tenantId at all.
--
-- P1 #7 (v0.1.0.2): "not in the list above" used to mean "no policy at all", which left
-- RefreshToken readable by any role that could SELECT it. It is now explicitly locked
-- down instead of merely omitted: RLS is enabled and forced, and the only policy is a
-- deny-by-default one, so a non-bootstrap role sees nothing. The bootstrap role bypasses
-- RLS via BYPASSRLS, which is how login/refresh keep working.
ALTER TABLE "RefreshToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RefreshToken" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refresh_token_deny_all ON "RefreshToken";
CREATE POLICY refresh_token_deny_all ON "RefreshToken"
  USING (false)
  WITH CHECK (false);
-- User is a cross-tenant identity record. It is intentionally not granted
-- general tenant CRUD. Access must be through a narrowly scoped identity
-- bootstrap path or membership-checked functions; do not add a broad policy.

-- Country and Currency are global reference tables. Runtime grants should be
-- SELECT only; writes belong to controlled migrations/admin tooling.

-- Ledger and payroll immutability triggers (journals, journal lines, stock movements, payroll runs/lines,
-- append-only AuditLog) are NOT part of this template. They live in the executable migrations
-- 0010_payroll_integrity_guards and 0011_ledger_immutability_guards.
