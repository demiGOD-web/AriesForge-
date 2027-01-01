export type UserRole = 'OWNER' | 'ADMIN' | 'MANAGER' | 'ACCOUNTANT' | 'STAFF';

export interface AuthUser {
  id: string;
  email: string;
  fullName?: string;
  name?: string;
  role: UserRole;
  tenantId: string;
  tenantSlug?: string;
  tenantName?: string;
  baseCurrencyCode?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
  user?: AuthUser;
}

export interface Branch {
  id: string;
  name: string;
  code: string;
  countryCode: string;
  operatingCurrencyCode: string;
  address?: string | null;
  city?: string | null;
  postalCode?: string | null;
  timeZone?: string | null;
  isActive?: boolean;
}

export interface CreateBranchInput {
  name: string;
  code: string;
  countryCode: string;
  operatingCurrencyCode: string;
  address?: string;
  city?: string;
}

export type LocationType = 'BAKERY' | 'OUTLET' | 'WAREHOUSE' | 'QC_WAREHOUSE' | 'OTHER';

export interface Warehouse {
  id: string;
  branchId?: string | null;
  code: string;
  name: string;
  type: LocationType;
  isCentral?: boolean;
  isActive?: boolean;
}

export interface CreateWarehouseInput {
  branchId?: string;
  code?: string;
  name: string;
  type?: LocationType;
  isCentral?: boolean;
}

export type ItemKind = 'MATERIAL' | 'PRODUCT';

export interface ProductVariant {
  id: string;
  label: string;
  barcode?: string | null;
  price?: number | string | null;
  cost?: number | string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description?: string | null;
  barcode?: string | null;
  wing?: string | null;
  salesTaxCode?: string | null;
  kind: ItemKind;
  unit?: string | null;
  category?: string | null;
  shelfLifeDays?: number | null;
  tracksLots?: boolean;
  minLevel?: number | string | null;
  reorderQty?: number | string | null;
  unitPrice?: number | string | null;
  costPrice?: number | string | null;
  isActive?: boolean;
  variants?: ProductVariant[];
}

export interface UpdateProductInput {
  sku?: string; name?: string; description?: string; unit?: string; category?: string; wing?: string; barcode?: string;
  shelfLifeDays?: number; tracksLots?: boolean; minLevel?: number; reorderQty?: number; unitPrice?: number; costPrice?: number; salesTaxCode?: string; isActive?: boolean;
}

export interface CreateVariantInput { label: string; barcode?: string; price?: number; cost?: number; sortOrder?: number }
export interface UpdateVariantInput extends Partial<CreateVariantInput> { isActive?: boolean }

export interface CreateProductInput {
  sku?: string;
  name: string;
  kind: ItemKind;
  unit?: string;
  category?: string;
  shelfLifeDays?: number;
  minLevel?: number;
  reorderQty?: number;
  unitPrice?: number;
  costPrice?: number;
}

export type StockMovementType = 'OPENING' | 'RECEIPT' | 'ISSUE' | 'TRANSFER_IN' | 'TRANSFER_OUT' | 'ADJUSTMENT';
export interface CreateStockMovementInput { warehouseId: string; productId: string; variantId?: string; movementType: StockMovementType; quantity: string; unitCost?: string; reference?: string; notes?: string; occurredAt?: string; lotId?: string; expiryAt?: string; supplierLot?: string }
export interface StockLot { id: string; no: string; productId: string; variantId?: string | null; warehouseId: string; source: string; sourceRef?: string | null; supplierRef?: string | null; supplierLot?: string | null; receivedAt: string; expiryAt?: string | null; quality: 'RELEASED' | 'HOLD' | 'REJECTED'; qualityNote?: string | null; quantity: number | string; expired?: boolean; usable?: boolean; product?: { id: string; sku: string; name: string; unit?: string | null; kind?: ItemKind }; variant?: { id: string; label: string } | null; warehouse?: { id: string; code: string; name: string } }
export interface TransferLine { id: string; productId: string; variantId?: string | null; qtySent: number | string; qtyReceived?: number | string | null; product?: { id: string; sku: string; name: string; unit?: string | null }; variant?: { id: string; label: string } | null }
export interface StockTransfer { id: string; no: string; status: 'IN_TRANSIT' | 'RECEIVED' | 'CANCELLED'; fromWarehouseId: string; toWarehouseId: string; from?: { id: string; code: string; name: string }; to?: { id: string; code: string; name: string }; sentAt: string; receivedAt?: string | null; notes?: string | null; discrepancy?: 'NONE' | 'OPEN' | 'RESOLVED'; discrepancyNote?: string | null; lines?: TransferLine[] }
export interface SendTransferInput { fromWarehouseId: string; toWarehouseId: string; lines: Array<{ productId: string; variantId?: string; qty: number }>; notes?: string }
export interface StockRow {
  id?: string;
  warehouseId?: string;
  warehouse?: { id: string; name: string; code?: string; type?: LocationType };
  productId?: string;
  product?: { id: string; name: string; sku?: string; kind?: ItemKind; unit?: string };
  variantId?: string | null;
  variant?: { id: string; label: string } | null;
  quantity: number | string;
}


export type CountReviewStatus = 'READY' | 'UNMATCHED' | 'INVALID' | 'BLOCKED';
export interface PendingStockCount {
  serverSeq: number; deviceId: string; sentBy: string; countedAt: string; receivedAt: string;
  status: CountReviewStatus; problem?: string; itemCode?: string; locationCode?: string; counted?: number | string;
  reference?: string; countedBy?: string;
  product?: { sku: string; name: string }; warehouse?: { code: string; name: string };
  value?: number | string | null; small?: boolean; needsFinance?: boolean; canApprove?: boolean;
  serverAtCount?: number | string; serverNow?: number | string; change?: number | string; stockMovedSinceCount?: boolean;
}
export interface CountSheet {
  id: string; title: string; dueDate: string; assignedTo?: string | null; status: 'OPEN' | 'CLOSED';
  warehouse: { code: string; name: string }; total: number; counted: number;
  missing: Array<{ sku: string; name: string }>; overdue: boolean;
}
export interface CountSheetOptions {
  places: Array<{ id: string; code: string; name: string }>;
  people: Array<{ userId: string; name: string }>;
}
export interface CountSpotCheck {
  serverSeq: number; countedAt: string; itemCode: string; locationCode: string; counted: number | string;
  reference?: string; countedBy?: string; product?: { sku: string; name: string }; warehouse?: { code: string; name: string };
  serverAtCount?: number | string; difference?: number | string; matches?: boolean; lastRegular?: { counted: number | string; decision: string; at: string } | null;
}
export interface MyStockCount {
  serverSeq: number; countedAt: string; reference?: string; itemCode: string; locationCode: string;
  counted: number | string | null; status: 'WAITING' | 'APPROVED' | 'REJECTED' | 'RECOUNT'; note?: string | null; decidedAt?: string | null;
}

export interface Supplier {
  id: string;
  code?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  taxNumber?: string | null;
  countryCode?: string | null;
  address?: string | null;
  paymentTermsDays?: number | null;
  reusesBatchCodes?: boolean;
  isActive?: boolean;
}

export interface CreateSupplierInput {
  name: string;
  email?: string;
  phone?: string;
  countryCode?: string;
  address?: string;
  paymentTermsDays?: number;
  reusesBatchCodes?: boolean;
}

export type PurchaseOrderStatus =
  | 'DRAFT'
  | 'APPROVED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CANCELLED'
  | 'CLOSED';

export interface PurchaseOrderItem {
  id: string;
  productId?: string | null;
  variantId?: string | null;
  productName: string;
  sku?: string | null;
  quantity: number | string;
  receivedQuantity?: number | string;
  unitPrice: number | string;
}

export interface PurchaseOrder {
  id: string;
  orderNumber: string;
  branchId: string;
  supplierId: string;
  supplier?: { id: string; name: string };
  status: PurchaseOrderStatus;
  currencyCode: string;
  orderDate?: string | null;
  expectedDate?: string | null;
  notes?: string | null;
  items?: PurchaseOrderItem[];
  createdAt?: string;
}

export interface CreatePurchaseOrderInput {
  branchId: string;
  supplierId: string;
  currencyCode: string;
  orderDate?: string;
  expectedDate?: string;
  notes?: string;
  items: Array<{
    productId?: string;
    variantId?: string;
    productName: string;
    sku?: string;
    quantity: number;
    unitPrice: number;
  }>;
}


export interface SupplierBill {
  id: string; supplierId: string; supplier?: { id: string; code?: string | null; name: string }; purchaseOrderId?: string | null;
  invoiceNumber: string; supplierReference?: string | null; invoiceDate: string; dueDate?: string | null;
  currencyCode: string; subtotal: number | string; taxAmount: number | string; total: number | string;
  amountPaid: number | string; status: 'DRAFT' | 'APPROVED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
  createdAt?: string; createdBy?: string; payments?: Array<{ id: string; paymentReference: string; paymentDate: string; amount: number | string }>;
}
export interface CreateSupplierBillInput { supplierId: string; purchaseOrderId?: string; invoiceNumber: string; supplierReference?: string; invoiceDate: string; dueDate?: string; currencyCode?: string; subtotal: number; taxAmount?: number }
export interface PurchaseOrderMatch { purchaseOrderId: string; orderNumber: string; currencyCode: string; status: string; orderedTotal: number | string; receivedValue: number | string; billedTotal: number | string; billedNotYetReceived: number | string; receivedNotYetBilled: number | string; overBilled: boolean; otherCurrencyBills?: Array<{ id: string; invoiceNumber: string; total: number | string; currencyCode: string; status: string }>; lines: Array<{ itemId: string; productName: string; ordered: number | string; received: number | string; outstanding: number | string; receivedValue: number | string }>; bills: Array<{ id: string; invoiceNumber: string; total: number | string; currencyCode: string; status: string }> }

export type RecipeKind = 'PRODUCT' | 'SUB_RECIPE';

export interface RecipeLine {
  id?: string;
  materialId?: string | null;
  componentId?: string | null;
  qty: number | string;
  material?: { id: string; sku?: string; name: string; unit?: string | null; costPrice?: number | string | null } | null;
  component?: { id: string; name?: string | null; unit?: string | null } | null;
}

export interface RecipeCost {
  materialCost: string;
  otherCost: string;
  totalCost: string;
  unitCost: string;
  materialsWithoutCost?: string[];
}

export interface RecipePreview {
  recipeId: string;
  outputQty: string;
  materials: Array<{ materialId: string; sku: string; name: string; unit?: string | null; qty: string; unitCost: string | null; lineCost: string }>;
  cost: RecipeCost;
}

export interface Recipe {
  id: string;
  kind: RecipeKind;
  productId?: string | null;
  variantId?: string | null;
  product?: { id: string; sku?: string; name: string; unit?: string | null } | null;
  name?: string | null;
  unit?: string | null;
  variant?: { id: string; label: string } | null;
  batchQty: number | string;
  otherCost?: number | string;
  notes?: string | null;
  isActive?: boolean;
  lines?: RecipeLine[];
  cost?: RecipeCost;
}

export interface CreateRecipeInput {
  kind?: RecipeKind;
  productId?: string;
  variantId?: string;
  name?: string;
  unit?: string;
  batchQty: number;
  otherCost?: number;
  notes?: string;
  lines: Array<{
    materialId?: string;
    componentId?: string;
    qty: number;
  }>;
}

export interface UpdateRecipeInput {
  name?: string;
  unit?: string;
  batchQty?: number;
  otherCost?: number;
  notes?: string;
  isActive?: boolean;
  lines?: CreateRecipeInput['lines'];
}

export interface ProductionSuggestLine {
  materialId: string;
  sku?: string;
  name: string;
  unit?: string | null;
  qty: string;
  unitCost: string | null;
}

export interface ProductionSuggestion {
  recipeId: string;
  qtyOut: string;
  lines: ProductionSuggestLine[];
  materialCost: string;
  otherCost: string;
  totalCost: string;
  unitCost: string;
  materialsWithoutCost?: string[];
}

export interface ProductionRun {
  id: string;
  no?: string | null;
  warehouseId: string;
  warehouse?: { id: string; name: string; code?: string } | null;
  productId: string;
  product?: { id: string; sku?: string; name: string; unit?: string | null } | null;
  variantId?: string | null;
  recipeId?: string | null;
  qtyOut: number | string;
  plannedQty?: number | string | null;
  rejectedQty?: number | string;
  lines?: Array<{ materialId: string; plannedQty: string; actualQty: string; unitCost: string; material?: { name: string; unit?: string | null } }>;
  materialCost?: number | string;
  otherCost?: number | string;
  totalCost?: number | string;
  unitCost?: number | string;
  notes?: string | null;
  producedAt?: string | null;
  createdAt?: string | null;
  materialsWithoutCost?: string[];
}

export interface CreateProductionRunInput {
  planId?: string;
  warehouseId: string;
  productId: string;
  variantId?: string;
  qtyOut: number;
  plannedQty?: number;
  rejectedQty?: number;
  lines?: Array<{ materialId: string; qty: number }>;
  notes?: string;
  producedAt?: string;
}

export type QualityFrequency =
  | 'PER_BATCH'
  | 'PER_SHIFT'
  | 'HOURLY'
  | 'DAILY'
  | 'PER_DELIVERY'
  | 'WEEKLY'
  | 'MONTHLY';

export type CcpLimitType = 'TEMPERATURE' | 'TIME' | 'PH' | 'AW' | 'METAL' | 'OTHER';

export interface CcpPoint {
  id: string;
  name: string;
  hazard?: string | null;
  limitType: CcpLimitType;
  limitMin?: number | string | null;
  limitMax?: number | string | null;
  limitUnit?: string | null;
  frequency: QualityFrequency;
  warehouseId?: string | null;
  correctiveAction?: string | null;
  isActive?: boolean;
}

export interface CreateCcpPointInput {
  name: string;
  hazard?: string;
  limitType: CcpLimitType;
  limitMin?: number;
  limitMax?: number;
  limitUnit?: string;
  frequency: QualityFrequency;
  warehouseId?: string;
  correctiveAction?: string;
}

export interface CcpCheckInput {
  value: number;
  batchRef?: string;
  notes?: string;
  correctiveAction?: string;
}

export type ColdUnitKind =
  | 'CHILLER'
  | 'FREEZER'
  | 'BLAST_CHILLER'
  | 'PROOFING_CABINET'
  | 'DISPLAY_CASE'
  | 'DELIVERY_VEHICLE'
  | 'DRY_STORE';

export interface ColdUnit {
  id: string;
  name: string;
  kind: ColdUnitKind;
  warehouseId?: string | null;
  minC?: number | string | null;
  maxC?: number | string | null;
  frequency: QualityFrequency;
  isActive?: boolean;
}

export interface CreateColdUnitInput {
  name: string;
  kind: ColdUnitKind;
  warehouseId?: string;
  minC?: number;
  maxC?: number;
  frequency: QualityFrequency;
}

export interface TempReadingInput {
  tempC: number;
  action?: string;
}

export type InstrumentKind =
  | 'SCALE'
  | 'THERMOMETER'
  | 'PROBE_THERMOMETER'
  | 'OVEN_THERMOMETER'
  | 'PH_METER'
  | 'MOISTURE_METER';

export type InstrumentStatus = 'ACTIVE' | 'OUT_OF_SERVICE' | 'RETIRED';

export interface QualityInstrument {
  id: string;
  name: string;
  kind: InstrumentKind;
  serialNo?: string | null;
  warehouseId?: string | null;
  intervalDays: number;
  status: InstrumentStatus;
  lastCalibratedAt?: string | null;
  nextDueAt?: string | null;
}

export interface CreateInstrumentInput {
  name: string;
  kind: InstrumentKind;
  serialNo?: string;
  warehouseId?: string;
  intervalDays: number;
}

export interface CalibrationInput {
  result: 'PASS' | 'FAIL';
  certificateRef?: string;
  notes?: string;
}

export type ToleranceType = 'ABS' | 'PCT';

export interface ProductSpec {
  id: string;
  productId: string;
  variantId?: string | null;
  product?: { id: string; sku?: string; name: string } | null;
  declaredNetWeight: number | string;
  unit: string;
  toleranceType: ToleranceType;
  toleranceValue: number | string;
  sampleSize: number;
  acceptNumber: number;
  effectiveFrom?: string | null;
}

export interface CreateProductSpecInput {
  productId: string;
  variantId?: string;
  declaredNetWeight: number;
  unit: string;
  toleranceType: ToleranceType;
  toleranceValue: number;
  sampleSize: number;
  acceptNumber: number;
}

export interface QualityAttention {
  unverifiedCcpFailures?: number;
  openTempExcursions?: number;
  overdueCalibrations?: number;
  [key: string]: unknown;
}



export type PlanStatus = 'DRAFT' | 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export interface PlanMaterial { materialId: string; name: string; unit: string; need: string; available: string; shortage: string }

export interface ProductionPlan {
  id: string;
  no: string;
  status: PlanStatus;
  dueDate: string;
  notes: string | null;
  warehouse: { id: string; code: string; name: string };
  product: { id: string; name: string; unit: string | null };
  variant: { id: string; label: string } | null;
  qty: string;
  madeQty: string;
  runCount: number;
  hasRecipe: boolean;
  recipeError: string | null;
  materials: PlanMaterial[];
}

export interface PlanOverview { plans: ProductionPlan[]; combined: Array<PlanMaterial & { warehouseId: string; warehouseName: string }> }

export interface ConsumptionReport {
  runCount: number;
  rows: Array<{
    materialId: string; name: string; unit: string; warehouseId: string; warehouseName: string;
    usedQty: string; plannedQty: string; cost: string; plannedCost: string; previousQty: string; previousCost: string;
    runIds: string[]; days: number[];
  }>;
}

export interface YieldReport {
  rows: Array<{ key: string; productId: string; name: string; runs: number; unplannedRuns: number; plannedQty: string; goodQty: string; goodOfPlannedQty: string; rejectedQty: string }>;
}
