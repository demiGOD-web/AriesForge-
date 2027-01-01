import { Injectable } from '@nestjs/common';
import { Readable } from 'stream';
import { TenantPrismaService } from '../database/tenant-prisma.service';

/**
 * The company's own data as one downloadable file (JSON lines, one row per line).
 *
 * - Owner only (see the controller) and every download is written to the company's audit log.
 * - Every query filters on this company's tenantId and runs through TenantPrismaService, which sets the tenant for
 *   row-level security (enforced once the RLS policies in prisma/security/rls-template are applied to the database).
 * - Only an allow-list of business tables is exported. Password hashes, refresh and reset tokens, and the
 *   platform's own tables are not on it. People are exported as email, name, role and status only.
 * - Not a point-in-time snapshot (tables are read one after another). It is for portability and cancellation;
 *   restoring a company is done from database backups, not from this file.
 */
export const EXPORT_TABLES: ReadonlyArray<{ table: string; delegate: string; paged: boolean }> = [
  { table: 'TenantCountry', delegate: 'tenantCountry', paged: false },
  { table: 'Branch', delegate: 'branch', paged: true },
  { table: 'Warehouse', delegate: 'warehouse', paged: true },
  { table: 'Account', delegate: 'account', paged: true },
  { table: 'TaxConfiguration', delegate: 'taxConfiguration', paged: true },
  { table: 'ExchangeRate', delegate: 'exchangeRate', paged: true },
  { table: 'Product', delegate: 'product', paged: true },
  { table: 'ProductVariant', delegate: 'productVariant', paged: true },
  { table: 'DocumentSequence', delegate: 'documentSequence', paged: false },
  { table: 'Recipe', delegate: 'recipe', paged: true },
  { table: 'RecipeLine', delegate: 'recipeLine', paged: true },
  { table: 'ProductionPlan', delegate: 'productionPlan', paged: true },
  { table: 'ProductionRun', delegate: 'productionRun', paged: true },
  { table: 'ProductionRunLine', delegate: 'productionRunLine', paged: true },
  { table: 'StockLot', delegate: 'stockLot', paged: true },
  { table: 'StockTransfer', delegate: 'stockTransfer', paged: true },
  { table: 'StockTransferLine', delegate: 'stockTransferLine', paged: true },
  { table: 'StockTransferLot', delegate: 'stockTransferLot', paged: true },
  { table: 'GoodsReceipt', delegate: 'goodsReceipt', paged: true },
  { table: 'GoodsReceiptLine', delegate: 'goodsReceiptLine', paged: true },
  { table: 'Till', delegate: 'till', paged: true },
  { table: 'TillSession', delegate: 'tillSession', paged: true },
  { table: 'TillSessionCount', delegate: 'tillSessionCount', paged: true },
  { table: 'TillCashMovement', delegate: 'tillCashMovement', paged: true },
  { table: 'Sale', delegate: 'sale', paged: true },
  { table: 'SaleLine', delegate: 'saleLine', paged: true },
  { table: 'SalePayment', delegate: 'salePayment', paged: true },
  { table: 'SaleReturn', delegate: 'saleReturn', paged: true },
  { table: 'SaleReturnLine', delegate: 'saleReturnLine', paged: true },
  { table: 'AccountMapping', delegate: 'accountMapping', paged: true },
  { table: 'AccountingSetting', delegate: 'accountingSetting', paged: true },
  { table: 'Customer', delegate: 'customer', paged: true },
  { table: 'Supplier', delegate: 'supplier', paged: true },
  { table: 'Invoice', delegate: 'invoice', paged: true },
  { table: 'InvoiceItem', delegate: 'invoiceItem', paged: true },
  { table: 'PurchaseOrder', delegate: 'purchaseOrder', paged: true },
  { table: 'PurchaseOrderItem', delegate: 'purchaseOrderItem', paged: true },
  { table: 'SupplierInvoice', delegate: 'supplierInvoice', paged: true },
  { table: 'SupplierPayment', delegate: 'supplierPayment', paged: true },
  { table: 'StockMovement', delegate: 'stockMovement', paged: true },
  { table: 'JournalEntry', delegate: 'journalEntry', paged: true },
  { table: 'JournalLine', delegate: 'journalLine', paged: true },
  { table: 'BankAccount', delegate: 'bankAccount', paged: true },
  { table: 'BankTransaction', delegate: 'bankTransaction', paged: true },
  { table: 'BankReconciliation', delegate: 'bankReconciliation', paged: true },
  { table: 'CustomerPayment', delegate: 'customerPayment', paged: true },
  { table: 'CcpPoint', delegate: 'ccpPoint', paged: true },
  { table: 'CcpCheck', delegate: 'ccpCheck', paged: true },
  { table: 'ColdUnit', delegate: 'coldUnit', paged: true },
  { table: 'TempLog', delegate: 'tempLog', paged: true },
  { table: 'Instrument', delegate: 'instrument', paged: true },
  { table: 'Calibration', delegate: 'calibration', paged: true },
  { table: 'ProductSpec', delegate: 'productSpec', paged: true },
  { table: 'CrmLead', delegate: 'crmLead', paged: true },
  { table: 'CrmTask', delegate: 'crmTask', paged: true },
  { table: 'CrmActivity', delegate: 'crmActivity', paged: true },
  { table: 'Vehicle', delegate: 'vehicle', paged: true },
  { table: 'Route', delegate: 'route', paged: true },
  { table: 'ProductionDepartment', delegate: 'productionDepartment', paged: true },
  { table: 'RouteStop', delegate: 'routeStop', paged: true },
  { table: 'Delivery', delegate: 'delivery', paged: true },
  { table: 'DeliveryStop', delegate: 'deliveryStop', paged: true },
  { table: 'FuelLog', delegate: 'fuelLog', paged: true },
  { table: 'Equipment', delegate: 'equipment', paged: true },
  { table: 'WorkOrder', delegate: 'workOrder', paged: true },
  { table: 'Shift', delegate: 'shift', paged: true },
  { table: 'Timesheet', delegate: 'timesheet', paged: true },
  { table: 'Rejection', delegate: 'rejection', paged: true },
  { table: 'Employee', delegate: 'employee', paged: true },
  { table: 'PayrollRun', delegate: 'payrollRun', paged: true },
  { table: 'PayrollLine', delegate: 'payrollLine', paged: true },
  { table: 'ApprovalRequest', delegate: 'approvalRequest', paged: true },
  { table: 'CountPolicy', delegate: 'countPolicy', paged: true },
  { table: 'CountSheet', delegate: 'countSheet', paged: true },
  { table: 'CountSheetLine', delegate: 'countSheetLine', paged: true },
  { table: 'SyncChange', delegate: 'syncChange', paged: true },
  { table: 'SyncCounter', delegate: 'syncCounter', paged: false },
  { table: 'SyncCountReview', delegate: 'syncCountReview', paged: true },
  { table: 'MembershipLocation', delegate: 'membershipLocation', paged: true },
  { table: 'AuditLog', delegate: 'auditLog', paged: true },
];

export const EXPORT_BATCH = 500;
const UNPAGED_CAP = 5000;

/** Belt and braces: whatever a future column is called, a secret-looking field never leaves in an export. */
export const SECRET_KEY = /(hash|secret|token|password)/i;
export function clean(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!SECRET_KEY.test(k)) out[k] = v;
  return out;
}
/** BigInt and Decimal survive as text; Date as ISO. */
export function line(table: string, row: Record<string, unknown>): string {
  return JSON.stringify({ table, row: clean(row) }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) + '\n';
}

@Injectable()
export class CompanyExportService {
  constructor(private readonly tenantDb: TenantPrismaService) {}

  /** Records the download in the company audit log, then returns the stream. */
  async start(tenantId: string, userId: string) {
    await this.tenantDb.runAudited(tenantId, userId, async () => ({ id: tenantId }), { action: 'COMPANY_EXPORTED', entityType: 'Company', entityId: r => r.id });
    return Readable.from(this.lines(tenantId));
  }

  private async *lines(tenantId: string): AsyncGenerator<string> {
    yield JSON.stringify({ export: 'AriesForge company data', format: 'jsonl', version: 1, tenantId, createdAt: new Date().toISOString(), note: 'Not a point-in-time snapshot. Use database backups to restore a company.' }) + '\n';
    // People: email, name, role and state only.
    let cursor: string | undefined;
    for (;;) {
      const batch = await this.tenantDb.run(tenantId, tx => tx.tenantMembership.findMany({
        where: { tenantId }, take: EXPORT_BATCH, orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, role: true, jobRole: true, isActive: true, createdAt: true, user: { select: { email: true, firstName: true, lastName: true } } },
      }));
      for (const m of batch) yield line('TenantMembership', m as unknown as Record<string, unknown>);
      if (batch.length < EXPORT_BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
    for (const t of EXPORT_TABLES) {
      if (!t.paged) {
        const rows: Array<Record<string, unknown>> = await this.tenantDb.run(tenantId, tx => (tx as any)[t.delegate].findMany({ where: { tenantId }, take: UNPAGED_CAP }));
        for (const r of rows) yield line(t.table, r);
        continue;
      }
      let after: string | undefined;
      for (;;) {
        const rows: Array<Record<string, unknown> & { id: string }> = await this.tenantDb.run(tenantId, tx => (tx as any)[t.delegate].findMany({
          where: { tenantId }, take: EXPORT_BATCH, orderBy: { id: 'asc' }, ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        }));
        for (const r of rows) yield line(t.table, r);
        if (rows.length < EXPORT_BATCH) break;
        after = rows[rows.length - 1].id;
      }
    }
    yield JSON.stringify({ end: true }) + '\n';
  }
}
