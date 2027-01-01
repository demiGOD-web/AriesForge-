import type {
  AuthTokens,
  CountSheet,
  CountSheetOptions,
  MyStockCount,
  PendingStockCount,
  CountSpotCheck,
  AuthUser,
  Branch,
  CalibrationInput,
  CcpCheckInput,
  CcpPoint,
  ColdUnit,
  CreateBranchInput,
  CreateCcpPointInput,
  CreateColdUnitInput,
  CreateInstrumentInput,
  CreateProductInput,
  CreateStockMovementInput,
  CreateVariantInput,
  CreateProductSpecInput,
  CreateProductionRunInput,
  ConsumptionReport,
  PlanOverview,
  PlanStatus,
  YieldReport,
  CreatePurchaseOrderInput,
  CreateRecipeInput,
  CreateSupplierInput,
  CreateWarehouseInput,
  Product,
  ProductVariant,
  StockLot,
  StockTransfer,
  SendTransferInput,
  UpdateProductInput,
  UpdateVariantInput,
  ProductSpec,
  ProductionRun,
  ProductionSuggestion,
  PurchaseOrder,
  QualityAttention,
  QualityInstrument,
  Recipe,
  RecipeKind,
  RecipePreview,
  StockRow,
  Supplier,
  SupplierBill,
  CreateSupplierBillInput,
  PurchaseOrderMatch,
  TempReadingInput,
  UpdateRecipeInput,
  Warehouse,
} from '../types/api';
import { apiRequest, getRefreshToken, setTokens, unwrapList } from './client';

export const authApi = {
  async login(email: string, password: string, tenantSlug: string): Promise<AuthTokens> {
    const tokens = await apiRequest<AuthTokens>('/auth/login', {
      method: 'POST',
      body: { email, password, tenantSlug },
      auth: false,
    });
    setTokens(tokens);
    return tokens;
  },

  async logout(): Promise<void> {
    const rt = getRefreshToken();
    try {
      if (rt) {
        await apiRequest('/auth/revoke', {
          method: 'POST',
          body: { refreshToken: rt },
          auth: false,
        });
      }
    } catch {
      // Clear local session even if the server cannot be reached.
    } finally {
      setTokens(null);
    }
  },

  me(): Promise<AuthUser> {
    return apiRequest<{ user: { id: string; email: string; firstName?: string; lastName?: string }; tenant: { id: string; name: string; slug: string; baseCurrencyCode: string }; role: AuthUser['role'] }>('/auth/me').then((m) => ({ ...m.user, fullName: [m.user.firstName, m.user.lastName].filter(Boolean).join(' '), role: m.role, tenantId: m.tenant.id, tenantName: m.tenant.name, tenantSlug: m.tenant.slug, baseCurrencyCode: m.tenant.baseCurrencyCode }));
  },
};

export const healthApi = {
  live(): Promise<unknown> {
    return apiRequest('/health/live', { auth: false });
  },
  ready(): Promise<unknown> {
    return apiRequest('/health/ready', { auth: false });
  },
};

export const branchesApi = {
  async list(): Promise<Branch[]> {
    const data = await apiRequest<unknown>('/branches');
    return unwrapList<Branch>(data);
  },
  create(input: CreateBranchInput): Promise<Branch> {
    return apiRequest<Branch>('/branches', { method: 'POST', body: input });
  },
};

export const inventoryApi = {
  async listWarehouses(includeInactive = true): Promise<Warehouse[]> {
    const data = await apiRequest<unknown>(
      `/inventory/warehouses?includeInactive=${includeInactive ? 'true' : 'false'}`,
    );
    return unwrapList<Warehouse>(data);
  },
  createWarehouse(input: CreateWarehouseInput): Promise<Warehouse> {
    return apiRequest<Warehouse>('/inventory/warehouses', { method: 'POST', body: input });
  },
  updateWarehouse(id: string, input: Partial<CreateWarehouseInput> & { isActive?: boolean }): Promise<Warehouse> {
    return apiRequest<Warehouse>(`/inventory/warehouses/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  },
  createMovement(input: CreateStockMovementInput): Promise<unknown> {
    return apiRequest('/inventory/movements', { method: 'POST', body: input });
  },
  async listStock(warehouseId?: string): Promise<StockRow[]> {
    const suffix = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
    const data = await apiRequest<unknown>(`/inventory/stock${suffix}`);
    return unwrapList<StockRow>(data);
  },
};

export const productsApi = {
  async list(includeInactive = true): Promise<Product[]> {
    return allPages<Product>(`/products?includeInactive=${includeInactive ? 'true' : 'false'}`, 1000);
  },
  create(input: CreateProductInput): Promise<Product> {
    return apiRequest<Product>('/products', { method: 'POST', body: input });
  },
  update(id: string, input: UpdateProductInput): Promise<Product> {
    return apiRequest<Product>(`/products/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  },
  addVariant(id: string, input: CreateVariantInput): Promise<ProductVariant> {
    return apiRequest<ProductVariant>(`/products/${encodeURIComponent(id)}/variants`, { method: 'POST', body: input });
  },
  updateVariant(id: string, variantId: string, input: UpdateVariantInput): Promise<ProductVariant> {
    return apiRequest<ProductVariant>(`/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}`, { method: 'PATCH', body: input });
  },
};

export const transfersApi = {
  async list(): Promise<StockTransfer[]> {
    const data = await apiRequest<unknown>('/transfers?take=200&skip=0');
    return unwrapList<StockTransfer>(data);
  },
  get(id: string): Promise<StockTransfer> { return apiRequest<StockTransfer>(`/transfers/${encodeURIComponent(id)}`); },
  send(input: SendTransferInput): Promise<StockTransfer> { return apiRequest<StockTransfer>('/transfers', { method: 'POST', body: input }); },
  receive(id: string, input: { lines?: Array<{ lineId: string; qtyReceived: number }>; discrepancyNote?: string }): Promise<StockTransfer> { return apiRequest<StockTransfer>(`/transfers/${encodeURIComponent(id)}/receive`, { method: 'POST', body: input }); },
  resolve(id: string, resolution: 'WRITTEN_OFF' | 'RETURNED', note: string): Promise<StockTransfer> { return apiRequest<StockTransfer>(`/transfers/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: { resolution, note } }); },
};

export const lotsApi = {
  async list(params: { warehouseId?: string; productId?: string; status?: string } = {}): Promise<StockLot[]> {
    const qs = new URLSearchParams(); Object.entries(params).forEach(([k, v]) => { if (v) qs.set(k, v); });
    const data = await apiRequest<unknown>(`/lots${qs.toString() ? `?${qs.toString()}` : ''}`);
    return unwrapList<StockLot>(data);
  },
  setQuality(id: string, quality: StockLot['quality'], note?: string): Promise<StockLot> { return apiRequest<StockLot>(`/lots/${encodeURIComponent(id)}/quality`, { method: 'PATCH', body: { quality, note } }); },
};

export const procurementApi = {
  async listSuppliers(includeInactive = true): Promise<Supplier[]> {
    const data = await apiRequest<unknown>(
      `/procurement/suppliers?includeInactive=${includeInactive ? 'true' : 'false'}`,
    );
    return unwrapList<Supplier>(data);
  },
  createSupplier(input: CreateSupplierInput): Promise<Supplier> {
    return apiRequest<Supplier>('/procurement/suppliers', { method: 'POST', body: input });
  },
  updateSupplier(id: string, input: Partial<CreateSupplierInput> & { isActive?: boolean }): Promise<Supplier> {
    return apiRequest<Supplier>(`/procurement/suppliers/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  },
  async listPurchaseOrders(): Promise<PurchaseOrder[]> {
    const data = await allPages<PurchaseOrder>('/procurement/purchase-orders', 200);
    return unwrapList<PurchaseOrder>(data);
  },
  getPurchaseOrder(id: string): Promise<PurchaseOrder> { return apiRequest<PurchaseOrder>(`/procurement/purchase-orders/${encodeURIComponent(id)}`); },
  createPurchaseOrder(input: CreatePurchaseOrderInput): Promise<PurchaseOrder> {
    return apiRequest<PurchaseOrder>('/procurement/purchase-orders', { method: 'POST', body: input });
  },
  approvePurchaseOrder(id: string): Promise<PurchaseOrder> { return apiRequest<PurchaseOrder>(`/procurement/purchase-orders/${encodeURIComponent(id)}/approve`, { method: 'POST', body: {} }); },
  receivePurchaseOrder(id: string, input: { warehouseId: string; lines?: Array<{ itemId: string; quantity: number; expiryAt?: string; supplierLot?: string }>; deliveryNote?: string; notes?: string }): Promise<PurchaseOrder & { receiptWarnings?: Array<{ level: 'info' | 'warn'; kind: string; message: string }> }> { return apiRequest<PurchaseOrder & { receiptWarnings?: Array<{ level: 'info' | 'warn'; kind: string; message: string }> }>(`/procurement/purchase-orders/${encodeURIComponent(id)}/receipts`, { method: 'POST', body: input }); },
  cancelPurchaseOrder(id: string, reason: string): Promise<PurchaseOrder> { return apiRequest<PurchaseOrder>(`/procurement/purchase-orders/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: { reason } }); },
  closePurchaseOrder(id: string, reason: string): Promise<PurchaseOrder> { return apiRequest<PurchaseOrder>(`/procurement/purchase-orders/${encodeURIComponent(id)}/close`, { method: 'POST', body: { reason } }); },
  matchPurchaseOrder(id: string): Promise<PurchaseOrderMatch> { return apiRequest<PurchaseOrderMatch>(`/procurement/purchase-orders/${encodeURIComponent(id)}/match`); },
  async listSupplierBills(): Promise<SupplierBill[]> { return allPages<SupplierBill>('/procurement/supplier-bills', 200, 'limit'); },
  createSupplierBill(input: CreateSupplierBillInput): Promise<SupplierBill> { return apiRequest<SupplierBill>('/procurement/supplier-bills', { method: 'POST', body: input }); },
  approveSupplierBill(id: string): Promise<unknown> { return apiRequest(`/procurement/supplier-bills/${encodeURIComponent(id)}/approve`, { method: 'POST', body: {} }); },
  voidSupplierBill(id: string, reason: string): Promise<unknown> { return apiRequest(`/procurement/supplier-bills/${encodeURIComponent(id)}/void`, { method: 'POST', body: { reason } }); },
  paySupplierBill(id: string, input: { amount: number; paymentReference: string; paymentDate?: string }): Promise<unknown> { return apiRequest(`/procurement/supplier-bills/${encodeURIComponent(id)}/payments`, { method: 'POST', body: input }); },
};

export const stockCountsApi = {
  async pending(): Promise<PendingStockCount[]> {
    return unwrapList<PendingStockCount>(await apiRequest<unknown>('/sync/counts/pending'));
  },
  async spotChecks(): Promise<CountSpotCheck[]> {
    return unwrapList<CountSpotCheck>(await apiRequest<unknown>('/sync/counts/spot-checks'));
  },
  async mine(): Promise<MyStockCount[]> {
    return unwrapList<MyStockCount>(await apiRequest<unknown>('/sync/counts/mine'));
  },
  approve(serverSeq: number, note?: string): Promise<{ stockMovementId?: string | null; change?: number | string }> {
    return apiRequest<{ stockMovementId?: string | null; change?: number | string }>(`/sync/counts/${serverSeq}/approve`, { method: 'POST', body: { note } });
  },
  recount(serverSeq: number, note: string): Promise<unknown> {
    return apiRequest(`/sync/counts/${serverSeq}/recount`, { method: 'POST', body: { note } });
  },
  reject(serverSeq: number, note?: string): Promise<unknown> {
    return apiRequest(`/sync/counts/${serverSeq}/reject`, { method: 'POST', body: { note } });
  },
  async sheets(): Promise<CountSheet[]> {
    return unwrapList<CountSheet>(await apiRequest<unknown>('/sync/sheets'));
  },
  sheetOptions(): Promise<CountSheetOptions> {
    return apiRequest<CountSheetOptions>('/sync/sheets/options');
  },
  createSheet(input: { warehouseId: string; title: string; dueDate: string; assignedTo?: string; productIds?: string[] }): Promise<{ id: string; lines: number }> {
    return apiRequest<{ id: string; lines: number }>('/sync/sheets', { method: 'POST', body: input });
  },
  closeSheet(id: string): Promise<unknown> {
    return apiRequest(`/sync/sheets/${encodeURIComponent(id)}/close`, { method: 'POST', body: {} });
  },
};

export const recipesApi = {
  async list(params: { kind?: RecipeKind; productId?: string; includeInactive?: boolean } = {}): Promise<Recipe[]> {
    const qs = new URLSearchParams();
    if (params.kind) qs.set('kind', params.kind);
    if (params.productId) qs.set('productId', params.productId);
    if (params.includeInactive !== undefined) qs.set('includeInactive', String(params.includeInactive));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await apiRequest<unknown>(`/recipes${suffix}`);
    return unwrapList<Recipe>(data);
  },
  get(id: string): Promise<Recipe> {
    return apiRequest<Recipe>(`/recipes/${encodeURIComponent(id)}`);
  },
  preview(id: string, outputQty: number): Promise<RecipePreview> {
    const qs = new URLSearchParams({ outputQty: String(outputQty) });
    return apiRequest<RecipePreview>(`/recipes/${encodeURIComponent(id)}/preview?${qs.toString()}`);
  },
  create(input: CreateRecipeInput): Promise<Recipe> {
    return apiRequest<Recipe>('/recipes', { method: 'POST', body: input });
  },
  update(id: string, input: UpdateRecipeInput): Promise<Recipe> {
    return apiRequest<Recipe>(`/recipes/${encodeURIComponent(id)}`, { method: 'PATCH', body: input });
  },
  replaceLines(id: string, lines: CreateRecipeInput['lines']): Promise<Recipe> {
    return apiRequest<Recipe>(`/recipes/${encodeURIComponent(id)}/lines`, { method: 'PUT', body: { lines } });
  },
};

export const productionApi = {
  plans(): Promise<PlanOverview> {
    return apiRequest<PlanOverview>('/production/plans');
  },
  createPlan(input: { warehouseId: string; productId: string; variantId?: string; qty: number; dueDate: string; notes?: string }): Promise<unknown> {
    return apiRequest('/production/plans', { method: 'POST', body: input });
  },
  setPlanStatus(id: string, status: PlanStatus): Promise<unknown> {
    return apiRequest(`/production/plans/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: { status } });
  },
  consumption(params: { from: string; to: string; previousFrom: string }): Promise<ConsumptionReport> {
    return apiRequest<ConsumptionReport>(`/production/reports/consumption?${new URLSearchParams(params).toString()}`);
  },
  yieldReport(params: { from: string; to: string; warehouseId?: string }): Promise<YieldReport> {
    const qs = new URLSearchParams({ from: params.from, to: params.to });
    if (params.warehouseId) qs.set('warehouseId', params.warehouseId);
    return apiRequest<YieldReport>(`/production/reports/yield?${qs.toString()}`);
  },
  suggest(params: { productId: string; variantId?: string; qty?: number }): Promise<ProductionSuggestion> {
    const qs = new URLSearchParams({ productId: params.productId });
    if (params.variantId) qs.set('variantId', params.variantId);
    if (params.qty !== undefined && Number.isFinite(params.qty)) qs.set('qty', String(params.qty));
    return apiRequest<ProductionSuggestion>(`/production/suggest?${qs.toString()}`);
  },
  async listRuns(params: { productId?: string; warehouseId?: string; take?: number; skip?: number } = {}): Promise<ProductionRun[]> {
    const qs = new URLSearchParams();
    if (params.productId) qs.set('productId', params.productId);
    if (params.warehouseId) qs.set('warehouseId', params.warehouseId);
    qs.set('take', String(params.take ?? 100));
    qs.set('skip', String(params.skip ?? 0));
    const data = await apiRequest<unknown>(`/production/runs?${qs.toString()}`);
    return unwrapList<ProductionRun>(data);
  },
  getRun(id: string): Promise<ProductionRun> {
    return apiRequest<ProductionRun>(`/production/runs/${encodeURIComponent(id)}`);
  },
  createRun(input: CreateProductionRunInput): Promise<ProductionRun> {
    return apiRequest<ProductionRun>('/production/runs', { method: 'POST', body: input });
  },
};

export const qualityApi = {
  attention(): Promise<QualityAttention> {
    return apiRequest<QualityAttention>('/quality/attention');
  },

  async listCcpPoints(): Promise<CcpPoint[]> {
    const data = await apiRequest<unknown>('/quality/ccp-points');
    return unwrapList<CcpPoint>(data);
  },
  createCcpPoint(input: CreateCcpPointInput): Promise<CcpPoint> {
    return apiRequest<CcpPoint>('/quality/ccp-points', { method: 'POST', body: input });
  },
  recordCcpCheck(ccpId: string, input: CcpCheckInput): Promise<unknown> {
    return apiRequest(`/quality/ccp-points/${encodeURIComponent(ccpId)}/checks`, { method: 'POST', body: input });
  },

  async listColdUnits(): Promise<ColdUnit[]> {
    const data = await apiRequest<unknown>('/quality/cold-units');
    return unwrapList<ColdUnit>(data);
  },
  createColdUnit(input: CreateColdUnitInput): Promise<ColdUnit> {
    return apiRequest<ColdUnit>('/quality/cold-units', { method: 'POST', body: input });
  },
  recordTempReading(unitId: string, input: TempReadingInput): Promise<unknown> {
    return apiRequest(`/quality/cold-units/${encodeURIComponent(unitId)}/logs`, { method: 'POST', body: input });
  },

  async listInstruments(): Promise<QualityInstrument[]> {
    const data = await apiRequest<unknown>('/quality/instruments');
    return unwrapList<QualityInstrument>(data);
  },
  createInstrument(input: CreateInstrumentInput): Promise<QualityInstrument> {
    return apiRequest<QualityInstrument>('/quality/instruments', { method: 'POST', body: input });
  },
  recordCalibration(instrumentId: string, input: CalibrationInput): Promise<unknown> {
    return apiRequest(`/quality/instruments/${encodeURIComponent(instrumentId)}/calibrations`, { method: 'POST', body: input });
  },

  async listSpecs(productId?: string): Promise<ProductSpec[]> {
    const suffix = productId ? `?productId=${encodeURIComponent(productId)}` : '';
    const data = await apiRequest<unknown>(`/quality/specs${suffix}`);
    return unwrapList<ProductSpec>(data);
  },
  createSpec(input: CreateProductSpecInput): Promise<ProductSpec> {
    return apiRequest<ProductSpec>('/quality/specs', { method: 'POST', body: input });
  },
  checkWeights(params: { productId: string; weights: string; variantId?: string }): Promise<unknown> {
    const qs = new URLSearchParams({ productId: params.productId, weights: params.weights });
    if (params.variantId) qs.set('variantId', params.variantId);
    return apiRequest(`/quality/specs/check-weights?${qs.toString()}`);
  },
};



export interface TillRecord { id: string; code: string; name: string; warehouseId: string; isActive: boolean; pricesIncludeTax: boolean; warehouse?: { id: string; name: string } }
export interface TillSessionRecord { id: string; no: string; tillId: string; status: 'OPEN' | 'CLOSED'; openingFloat: number | string; openedAt: string; closedAt?: string | null; till?: { id: string; code: string; name: string }; summary?: { expected?: Record<string, number | string>; mustCount?: string[]; sales?: number; salesTotal?: number | string } }
export interface SaleRecord { id: string; no: string; soldAt: string; currencyCode: string; session?: { id: string; no?: string; tillId?: string }; total: number | string; subtotal: number | string; taxTotal: number | string; changeGiven: number | string; lines: Array<{ id: string; productId: string; productName: string; variantLabel?: string | null; quantity: number | string; unitPrice: number | string; lineTotal: number | string }>; payments: Array<{ method: string; amount: number | string }> }
export interface SaleReturnRecord { id: string; no: string; saleId: string; reason: string; refundMethod: string; refundTotal: number | string; createdAt: string; lines: Array<{ saleLineId: string; quantity: number | string; disposition: string; amount: number | string }> }
export interface CustomerRecord { id: string; name?: string; code?: string; email?: string; phone?: string }
export interface CreateSalePayload { sessionId: string; customerId?: string; lines: Array<{ productId: string; variantId?: string; quantity: number; unitPrice?: number; discountPercent?: number }>; payments: Array<{ method: 'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER' | 'ACCOUNT'; amount: number; reference?: string }> }
export interface CreateReturnPayload { saleId: string; sessionId: string; reason: string; refundMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER' | 'ACCOUNT'; lines: Array<{ saleLineId: string; quantity: number; disposition: 'RESTOCK' | 'WASTE'; expiryAt?: string }> }

export const salesApi = {
  async tills(): Promise<TillRecord[]> { return unwrapList<TillRecord>(await apiRequest<unknown>('/tills')); },
  async sessions(status?: 'OPEN' | 'CLOSED'): Promise<TillSessionRecord[]> { return unwrapList<TillSessionRecord>(await apiRequest<unknown>(`/till-sessions?take=200${status ? `&status=${status}` : ''}`)); },
  openSession(input: { tillId: string; openingFloat: number }): Promise<TillSessionRecord> { return apiRequest('/till-sessions', { method: 'POST', body: input }); },
  session(id: string): Promise<TillSessionRecord> { return apiRequest(`/till-sessions/${encodeURIComponent(id)}`); },
  cashMovement(id: string, input: { kind: 'PAID_IN' | 'PAID_OUT' | 'DROP'; amount: number; reason: string }): Promise<unknown> { return apiRequest(`/till-sessions/${encodeURIComponent(id)}/cash-movements`, { method: 'POST', body: input }); },
  closeSession(id: string, input: { counts: Array<{ method: 'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER'; counted: number }>; notes?: string }): Promise<TillSessionRecord> { return apiRequest(`/till-sessions/${encodeURIComponent(id)}/close`, { method: 'POST', body: input }); },
  async list(params: { take?: number; skip?: number } = {}): Promise<SaleRecord[]> { return unwrapList<SaleRecord>(await apiRequest<unknown>(`/sales?take=${params.take ?? 100}&skip=${params.skip ?? 0}`)); },
  create(input: CreateSalePayload): Promise<SaleRecord> { return apiRequest('/sales', { method: 'POST', body: input }); },
  async returns(): Promise<SaleReturnRecord[]> { return unwrapList<SaleReturnRecord>(await apiRequest<unknown>('/sale-returns?take=100')); },
  createReturn(input: CreateReturnPayload): Promise<SaleReturnRecord> { return apiRequest('/sale-returns', { method: 'POST', body: input }); },
  async customers(): Promise<CustomerRecord[]> { return unwrapList<CustomerRecord>(await apiRequest<unknown>('/customers')); },
};

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export interface LedgerAccount { id: string; code: string; name: string; type: AccountType; currencyCode?: string | null; isActive?: boolean }
export interface JournalLine { id?: string; accountId: string; description?: string | null; debit: number | string; credit: number | string; currencyCode: string }
export interface JournalEntry { id: string; journalNumber: string; transactionDate: string; description: string; reference?: string | null; status: string; branch?: { id: string; name: string }; lines: JournalLine[] }
export interface TrialBalanceReport { asOf?: string | null; accounts: Array<{ code: string; name: string; type: string; debit: number | string; credit: number | string }>; totalDebit: number | string; totalCredit: number | string; balanced: boolean }
export interface ProfitLossReport { from?: string | null; to?: string | null; revenue: Array<{ code: string; name: string; amount: number | string }>; totalRevenue: number | string; expenses: Array<{ code: string; name: string; amount: number | string }>; totalExpenses: number | string; profit: number | string }
export interface BalanceSheetReport { asOf: string; assets: Array<{ code: string; name: string; amount: number | string }>; totalAssets: number | string; liabilities: Array<{ code: string; name: string; amount: number | string }>; totalLiabilities: number | string; equity: Array<{ code: string; name: string; amount: number | string }>; earningsNotYetClosed: number | string; totalEquity: number | string; balanced: boolean }

export const accountingApi = {
  async accounts(): Promise<LedgerAccount[]> { return unwrapList<LedgerAccount>(await apiRequest<unknown>('/accounting/accounts')); },
  createAccount(input: { code: string; name: string; type: AccountType; currencyCode?: string }): Promise<LedgerAccount> { return apiRequest('/accounting/accounts', { method: 'POST', body: input }); },
  async journals(): Promise<JournalEntry[]> { return allPages<JournalEntry>('/accounting/journals', 200); },
  createJournal(input: { branchId: string; transactionDate: string; description: string; reference?: string; lines: Array<{ accountId: string; description?: string; debit: string; credit: string; currencyCode: string }> }): Promise<JournalEntry> { return apiRequest('/accounting/journals', { method: 'POST', body: input }); },
  postJournal(id: string): Promise<JournalEntry> { return apiRequest(`/accounting/journals/${encodeURIComponent(id)}/post`, { method: 'POST', body: {} }); },
  async pendingPostings(): Promise<Array<{ type: string; id: string; no: string; at: string }>> { return unwrapList(await apiRequest<unknown>('/accounting/postings/pending')); },
  runPostings(limit = 100): Promise<{ posted: Array<{ type: string; no: string; journalNumber: string }>; skipped: Array<{ type: string; no: string; reason: string }> }> { return apiRequest('/accounting/postings/run', { method: 'POST', body: { limit } }); },
  seedChart(): Promise<{ created: number; mapped: number; skipped: string[] }> { return apiRequest('/accounting/chart/seed', { method: 'POST', body: {} }); },
  mappings(): Promise<{ mappings: Array<{ role: string; accountId: string; account: LedgerAccount }>; missing: string[] }> { return apiRequest('/accounting/mappings'); },
  async trialBalance(asOf: string): Promise<TrialBalanceReport> { return apiRequest(`/accounting/trial-balance?asOf=${encodeURIComponent(asOf)}`); },
  async profitAndLoss(from: string, to: string): Promise<ProfitLossReport> { return apiRequest(`/accounting/profit-and-loss?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`); },
  async balanceSheet(asOf: string): Promise<BalanceSheetReport> { return apiRequest(`/accounting/balance-sheet?asOf=${encodeURIComponent(asOf)}`); },
};

async function allPages<T>(path: string, size: number, sizeKey = 'take'): Promise<T[]> {
  const out: T[] = [];
  for (let skip = 0; ; skip += size) {
    const page = unwrapList<T>(await apiRequest<unknown>(`${path}${path.includes('?') ? '&' : '?'}${sizeKey}=${size}&skip=${skip}`));
    out.push(...page);
    if (page.length < size) return out;
  }
}
export const allSaleCustomers = () => allPages<CustomerRecord>('/customers', 200);
export const tillStock = (tillId: string) => apiRequest<Array<{ productId: string; variantId: string | null; quantity: number }>>(`/tills/${encodeURIComponent(tillId)}/stock`);
export const quoteSale = (body: { sessionId: string; customerId?: string; lines: unknown[]; payments: [] }) => apiRequest<{ total: string; taxTotal: string; currencyCode: string }>('/sales/quote', { method: 'POST', body });
export const reverseJournal = (id: string, reason: string) => apiRequest(`/accounting/journals/${encodeURIComponent(id)}/reverse`, { method: 'POST', body: { reason } });
