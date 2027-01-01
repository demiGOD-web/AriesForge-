/**
 * The kinds of document and master record that get a company-wide running number.
 * Defaults copy the web app's existing style (PO-00001, MAT-001, ...) so migrated data keeps its look.
 * A company can change the prefix and padding of a series (PUT /api/numbering/:key); the key itself is fixed.
 */
export const DOCUMENT_KEYS = {
  MATERIAL: { prefix: 'MAT-', padding: 3, label: 'Raw material' },
  PRODUCT: { prefix: 'PRD-', padding: 3, label: 'Finished product' },
  SUPPLIER: { prefix: 'SUP-', padding: 2, label: 'Supplier' },
  EMPLOYEE: { prefix: 'EMP-', padding: 3, label: 'Employee' },
  VEHICLE: { prefix: 'VEH-', padding: 2, label: 'Vehicle' },
  ROUTE: { prefix: 'RTE-', padding: 2, label: 'Delivery route' },
  EQUIPMENT: { prefix: 'EQP-', padding: 3, label: 'Equipment' },
  LOCATION_BAKERY: { prefix: 'BAK-', padding: 2, label: 'Bakery' },
  LOCATION_OUTLET: { prefix: 'OUT-', padding: 2, label: 'Outlet' },
  LOCATION_WAREHOUSE: { prefix: 'WHS-', padding: 2, label: 'Warehouse' },
  LOCATION_QC_WAREHOUSE: { prefix: 'QCW-', padding: 2, label: 'Quality-control warehouse' },
  LOCATION_OTHER: { prefix: 'LOC-', padding: 2, label: 'Other location' },
  PURCHASE_ORDER: { prefix: 'PO-', padding: 5, label: 'Purchase order' },
  GOODS_RECEIPT: { prefix: 'GRN-', padding: 5, label: 'Goods received note' },
  SUPPLIER_BILL: { prefix: 'BILL-', padding: 5, label: 'Supplier bill' },
  REQUISITION: { prefix: 'REQ-', padding: 5, label: 'Requisition' },
  STOCK_TRANSFER: { prefix: 'STX-', padding: 5, label: 'Stock transfer' },
  STOCK_COUNT: { prefix: 'CNT-', padding: 5, label: 'Stock count' },
  LOT: { prefix: 'LOT-', padding: 5, label: 'Lot' },
  PRODUCTION_RUN: { prefix: 'PRD-', padding: 5, label: 'Production run' },
  PRODUCTION_PLAN: { prefix: 'PLN-', padding: 5, label: 'Production plan' },
  FINISHED_BATCH: { prefix: 'FGB-', padding: 5, label: 'Finished-goods batch' },
  SALE: { prefix: 'SAL-', padding: 5, label: 'Sale' },
  SALES_ORDER: { prefix: 'SO-', padding: 5, label: 'Sales order' },
  QUOTATION: { prefix: 'QUO-', padding: 5, label: 'Quotation' },
  REJECTION: { prefix: 'REJ-', padding: 5, label: 'Rejection' },
  SALES_INVOICE: { prefix: 'SINV-', padding: 5, label: 'Sales invoice' },
  DELIVERY: { prefix: 'DEL-', padding: 5, label: 'Delivery' },
  RETURN: { prefix: 'RTN-', padding: 5, label: 'Return' },
  TILL_SESSION: { prefix: 'TSN-', padding: 5, label: 'Till session' },
  CUSTOMER_PAYMENT: { prefix: 'RCP-', padding: 5, label: 'Customer payment' },
  JOURNAL: { prefix: 'JNL-', padding: 5, label: 'Journal entry' },
  QUALITY_CASE: { prefix: 'QNC-', padding: 5, label: 'Quality case' },
  MAINTENANCE_ORDER: { prefix: 'MNT-', padding: 5, label: 'Maintenance order' },
} as const;

export type DocumentKey = keyof typeof DOCUMENT_KEYS;

export function isDocumentKey(k: string): k is DocumentKey {
  return Object.prototype.hasOwnProperty.call(DOCUMENT_KEYS, k);
}

/** 42 with prefix "PO-" and padding 5 gives PO-00042. A number longer than the padding is never cut. */
export function formatDocumentNumber(prefix: string, padding: number, value: number): string {
  return prefix + String(value).padStart(Math.max(0, padding), '0');
}

/** Allowed prefix: capital letters, digits and hyphens, 1 to 12 characters, starting with a letter or digit. */
export const PREFIX_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,11}$/;
