import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PurchaseOrderStatus } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreatePurchaseOrderDto } from './dto/create-purchase-order.dto';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { ListPurchaseOrdersDto, ReasonDto, ReceiveGoodsDto } from './dto/procurement.dto';
import { UpdateSupplierDto } from './dto/update-supplier.dto';

type Tx = Prisma.TransactionClient;
const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const plain = (n: bigint) => { const s = fromMicro(n); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
const PO_INCLUDE = { supplier: true, branch: true, items: true, receipts: { include: { lines: true, warehouse: { select: { id: true, code: true, name: true } } }, orderBy: { receivedAt: 'asc' as const } } } as const;

/**
 * Suppliers and purchase orders. An order is received in as many deliveries as it takes: each delivery is a goods
 * receipt that posts stock through the ledger (one lot per delivery line for items that track lots, with the supplier's
 * lot code and the expiry date), and the order moves from approved to partly received to received on its own.
 */
@Injectable()
export class ProcurementService {
 constructor(private readonly db: TenantPrismaService, private readonly ledger: StockLedgerService, private readonly numbers: DocumentNumberService) {}

 suppliers(tenantId: string, includeInactive = false) {
  return this.db.run(tenantId, (tx) => tx.supplier.findMany({ where: { tenantId, ...(includeInactive ? {} : { isActive: true }) }, orderBy: { name: 'asc' } }));
 }

 createSupplier(tenantId: string, userId: string, dto: CreateSupplierDto) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   const code = (await this.numbers.issue(tx, tenantId, 'SUPPLIER')).number;
   return tx.supplier.create({ data: { tenantId, code, name: dto.name.trim(), email: dto.email?.trim().toLowerCase(), phone: dto.phone, taxNumber: dto.taxNumber, countryCode: dto.countryCode?.toUpperCase(), address: dto.address, paymentTermsDays: dto.paymentTermsDays, reusesBatchCodes: dto.reusesBatchCodes ?? false } });
  }, { action: 'SUPPLIER_CREATED', entityType: 'Supplier', entityId: (r) => r.id, metadata: (r) => ({ code: r.code }) });
 }

 async updateSupplier(tenantId: string, userId: string, id: string, dto: UpdateSupplierDto) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   const row = await tx.supplier.findFirst({ where: { tenantId, id }, select: { id: true } });
   if (!row) throw new NotFoundException('Supplier not found');
   return tx.supplier.update({ where: { id }, data: { name: dto.name?.trim(), email: dto.email?.trim().toLowerCase(), phone: dto.phone, taxNumber: dto.taxNumber, countryCode: dto.countryCode?.toUpperCase(), address: dto.address, paymentTermsDays: dto.paymentTermsDays, reusesBatchCodes: dto.reusesBatchCodes, isActive: dto.isActive } });
  }, { action: 'SUPPLIER_UPDATED', entityType: 'Supplier', entityId: (r) => r.id, metadata: (r) => ({ code: r.code, isActive: r.isActive }) });
 }

 purchaseOrders(tenantId: string, q: ListPurchaseOrdersDto = {}) {
  return this.db.run(tenantId, (tx) => tx.purchaseOrder.findMany({
   where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) },
   include: { supplier: true, branch: true, items: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
  }));
 }

 async purchaseOrder(tenantId: string, id: string) {
  const po = await this.db.run(tenantId, (tx) => tx.purchaseOrder.findFirst({ where: { tenantId, id }, include: PO_INCLUDE }));
  if (!po) throw new NotFoundException('Purchase order not found');
  return po;
 }

 async createPurchaseOrder(tenantId: string, userId: string, dto: CreatePurchaseOrderDto) {
  if (!dto.items?.length) throw new BadRequestException('At least one purchase order line is required');
  return this.db.runAudited(tenantId, userId, async (tx) => {
   const [branch, supplier, tenant] = await Promise.all([
    tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true } }),
    tx.supplier.findFirst({ where: { tenantId, id: dto.supplierId, isActive: true } }),
    tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } }),
   ]);
   if (!branch || !supplier || !tenant) throw new NotFoundException('Branch, supplier or tenant not found');
   const currencyCode = dto.currencyCode.toUpperCase();
   const orderDate = dto.orderDate ? new Date(dto.orderDate) : new Date();
   const fx = currencyCode === tenant.baseCurrencyCode ? new Prisma.Decimal(1) : await this.resolveFx(tx, tenantId, currencyCode, tenant.baseCurrencyCode, orderDate);
   const items: { tenantId: string; productId?: string; variantId?: string; productName: string; sku?: string; quantity: Prisma.Decimal; unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal }[] = [];
   let subtotal = new Prisma.Decimal(0);
   for (const line of dto.items) {
    const qty = new Prisma.Decimal(line.quantity); const price = new Prisma.Decimal(line.unitPrice); const lineTotal = qty.mul(price);
    if (line.productId) {
     const product = await tx.product.findFirst({ where: { tenantId, id: line.productId, isActive: true }, select: { id: true } });
     if (!product) throw new NotFoundException(`Product ${line.productId} not found`);
     const sizes = await tx.productVariant.findMany({ where: { tenantId, productId: line.productId, isActive: true }, select: { id: true } });
     if (sizes.length && !line.variantId) throw new BadRequestException(`Choose a size for ${line.productName}`);
     if (line.variantId && !sizes.some((s) => s.id === line.variantId)) throw new BadRequestException(`That size does not belong to ${line.productName}`);
    } else if (line.variantId) throw new BadRequestException('A size needs an item');
    subtotal = subtotal.add(lineTotal);
    items.push({ tenantId, productId: line.productId, variantId: line.variantId, productName: line.productName.trim(), sku: line.sku, quantity: qty, unitPrice: price, lineTotal });
   }
   const orderNumber = dto.orderNumber?.trim() || (await this.numbers.issue(tx, tenantId, 'PURCHASE_ORDER')).number;
   try {
    const po = await tx.purchaseOrder.create({
     data: { tenantId, branchId: branch.id, supplierId: supplier.id, orderNumber, currencyCode, baseCurrencyCode: tenant.baseCurrencyCode, exchangeRateToBase: fx, subtotal, total: subtotal, baseTotal: subtotal.mul(fx), orderDate, expectedDate: dto.expectedDate ? new Date(dto.expectedDate) : null, notes: dto.notes, createdBy: userId },
    });
    // Lines go in as plain rows: a nested create is ambiguous because the item and the size both reference the company id.
    await tx.purchaseOrderItem.createMany({ data: items.map((i) => ({ ...i, purchaseOrderId: po.id })) });
    return await tx.purchaseOrder.findFirstOrThrow({ where: { tenantId, id: po.id }, include: { items: true, supplier: true } });
   } catch (e) { if (this.isUnique(e)) throw new ConflictException('Purchase order number already exists'); throw e; }
  }, { action: 'PURCHASE_ORDER_CREATED', entityType: 'PurchaseOrder', entityId: (r) => r.id, metadata: (r) => ({ orderNumber: r.orderNumber, currencyCode: r.currencyCode, baseCurrencyCode: r.baseCurrencyCode, exchangeRateToBase: r.exchangeRateToBase.toString() }) });
 }

 async approve(tenantId: string, userId: string, id: string) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id } });
   if (!po) throw new NotFoundException('Purchase order not found');
   if (po.status !== PurchaseOrderStatus.DRAFT) throw new ConflictException('Only draft purchase orders can be approved');
   if (po.createdBy === userId) throw new ConflictException('Maker-checker policy: the purchase order creator cannot approve their own order');
   const claimed = await tx.purchaseOrder.updateMany({ where: { id, tenantId, status: PurchaseOrderStatus.DRAFT, createdBy: { not: userId } }, data: { status: PurchaseOrderStatus.APPROVED } });
   if (claimed.count !== 1) throw new ConflictException('Purchase order changed concurrently or approval is not permitted');
   await tx.approvalRequest.create({ data: { tenantId, entityType: 'PurchaseOrder', entityId: id, requestedBy: po.createdBy, status: 'APPROVED', decisionBy: userId, decisionAt: new Date(), decisionNote: 'Approved by authorized approver' } });
   return tx.purchaseOrder.findFirstOrThrow({ where: { id, tenantId } });
  }, { action: 'PURCHASE_ORDER_APPROVED', entityType: 'PurchaseOrder', entityId: (r) => r.id });
 }

 /** An order nobody has delivered against can be called off. */
 async cancel(tenantId: string, userId: string, id: string, dto: ReasonDto) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   await this.lock(tx, tenantId, id);
   const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id }, include: { receipts: { select: { id: true } } } });
   if (!po) throw new NotFoundException('Purchase order not found');
   if (po.status !== 'DRAFT' && po.status !== 'APPROVED') throw new ConflictException('Only an order with nothing received can be cancelled; use close for a part-delivered order');
   if (po.receipts.length) throw new ConflictException('Goods have been received against this order');
   return tx.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED', notes: [po.notes, `Cancelled: ${dto.reason.trim()}`].filter(Boolean).join('\n') } });
  }, { action: 'PURCHASE_ORDER_CANCELLED', entityType: 'PurchaseOrder', entityId: (r) => r.id });
 }

 /** The supplier will not deliver the rest: the order is finished with what has arrived. */
 async close(tenantId: string, userId: string, id: string, dto: ReasonDto) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   await this.lock(tx, tenantId, id);
   const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id } });
   if (!po) throw new NotFoundException('Purchase order not found');
   if (po.status !== 'PARTIALLY_RECEIVED') throw new ConflictException('Only a part-delivered order can be closed short');
   return tx.purchaseOrder.update({ where: { id }, data: { status: 'RECEIVED', notes: [po.notes, `Closed short: ${dto.reason.trim()}`].filter(Boolean).join('\n') } });
  }, { action: 'PURCHASE_ORDER_CLOSED_SHORT', entityType: 'PurchaseOrder', entityId: (r) => r.id });
 }

 /** Books in one delivery. Quantities above what is still outstanding are refused. */
 async receiveGoods(tenantId: string, userId: string, id: string, dto: ReceiveGoodsDto) {
  return this.db.runAudited(tenantId, userId, async (tx) => {
   await this.lock(tx, tenantId, id);
   const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id }, include: { items: true, supplier: true } });
   if (!po) throw new NotFoundException('Purchase order not found');
   if (po.status !== 'APPROVED' && po.status !== 'PARTIALLY_RECEIVED') throw new ConflictException('Purchase order must be approved before receiving');
   const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: dto.warehouseId, branchId: po.branchId, isActive: true } });
   if (!warehouse) throw new NotFoundException('Active warehouse for the purchase order branch not found');
   const outstanding = (i: (typeof po.items)[number]) => micro(i.quantity) - micro(i.receivedQuantity);
   const asked = new Map<string, { qty: bigint; expiryAt?: string; supplierLot?: string }>();
   if (dto.lines?.length) {
    for (const l of dto.lines) {
     if (asked.has(l.itemId)) throw new BadRequestException('A line is listed twice');
     asked.set(l.itemId, { qty: micro(l.quantity), expiryAt: l.expiryAt, supplierLot: l.supplierLot });
    }
   } else {
    for (const i of po.items) if (i.productId && outstanding(i) > 0n) asked.set(i.id, { qty: outstanding(i) });
   }
   if (!asked.size) throw new BadRequestException('Nothing outstanding to receive');
   for (const k of asked.keys()) if (!po.items.some((i) => i.id === k)) throw new BadRequestException('A line does not belong to this purchase order');
   const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
   if (!Number.isFinite(receivedAt.getTime())) throw new BadRequestException('The receipt date is invalid');
   for (const item of po.items) {
    const want = asked.get(item.id);
    if (want && want.qty > outstanding(item)) throw new BadRequestException(`${item.productName}: only ${plain(outstanding(item))} still outstanding`);
   }
   // Preserve the legacy supplier-batch rules on the server: normalize codes, reject inconsistent expiry,
   // and allow reuse only when the supplier is explicitly configured to reuse codes.
   const batchWarnings = await this.validateSupplierBatches(tx, tenantId, po, asked, receivedAt);
   const no = (await this.numbers.issue(tx, tenantId, 'GOODS_RECEIPT')).number;
   const receipt = await tx.goodsReceipt.create({ data: { tenantId, no, purchaseOrderId: po.id, warehouseId: warehouse.id, deliveryNote: dto.deliveryNote, notes: dto.notes, receivedAt, receivedBy: userId } });
   for (const item of [...po.items].sort((a, b) => a.id.localeCompare(b.id))) {
    const want = asked.get(item.id);
    if (!want) continue;
    if (!item.productId) throw new BadRequestException(`${item.productName} has no item attached, so it cannot be received into stock`);
    if (want.qty > outstanding(item)) throw new BadRequestException(`${item.productName}: only ${plain(outstanding(item))} still outstanding`);
    const unitCost = item.unitPrice.mul(po.exchangeRateToBase).toDecimalPlaces(6);
    const [m] = await this.ledger.postMany(tx, tenantId, userId, {
     warehouseId: warehouse.id, productId: item.productId, variantId: item.variantId, movementType: 'RECEIPT', quantity: D(want.qty), unitCost,
     reference: no, notes: `Purchase order ${po.orderNumber}`, occurredAt: receivedAt, expiryAt: want.expiryAt ? new Date(want.expiryAt) : undefined,
     lot: { source: 'RECEIPT', sourceRef: po.orderNumber, supplierRef: po.supplier.code ?? po.supplier.name, supplierLot: want.supplierLot },
    });
    await tx.goodsReceiptLine.create({ data: { tenantId, receiptId: receipt.id, purchaseOrderItemId: item.id, productId: item.productId, variantId: item.variantId, quantity: D(want.qty), unitCost, lotId: m.lotId } });
    await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { receivedQuantity: D(micro(item.receivedQuantity) + want.qty) } });
   }
   const after = await tx.purchaseOrderItem.findMany({ where: { tenantId, purchaseOrderId: id } });
   const complete = after.filter((i) => i.productId).every((i) => micro(i.quantity) - micro(i.receivedQuantity) <= 0n);
   await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });
   const result = await tx.purchaseOrder.findFirstOrThrow({ where: { tenantId, id }, include: PO_INCLUDE });
   return { ...result, receiptWarnings: batchWarnings };
  }, { action: 'PURCHASE_ORDER_RECEIVED', entityType: 'PurchaseOrder', entityId: (r) => r.id, metadata: (r) => ({ status: r.status, receipts: r.receipts.length }) });
 }


 /**
  * Ordered against received against billed, for the order as a whole. Bills are matched on the order id; only bills in the
  * order's own currency are added up, and any in another currency are listed so nothing is silently ignored.
  */
 async match(tenantId: string, id: string) {
  return this.db.run(tenantId, async (tx) => {
   const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id }, include: { items: true } });
   if (!po) throw new NotFoundException('Purchase order not found');
   const bills = await tx.supplierInvoice.findMany({ where: { tenantId, purchaseOrderId: id, status: { not: 'VOID' } }, select: { id: true, invoiceNumber: true, total: true, currencyCode: true, status: true } });
   let received = 0n;
   const lines = po.items.map((i) => {
    const value = (micro(i.receivedQuantity) * micro(i.unitPrice)) / 1_000_000n;
    received += value;
    return { itemId: i.id, productName: i.productName, ordered: i.quantity, received: i.receivedQuantity, outstanding: D(micro(i.quantity) - micro(i.receivedQuantity)), receivedValue: D(value) };
   });
   const same = bills.filter((b) => b.currencyCode === po.currencyCode);
   const billed = same.reduce((s, b) => s + micro(b.total), 0n);
   return {
    purchaseOrderId: po.id, orderNumber: po.orderNumber, currencyCode: po.currencyCode, status: po.status,
    orderedTotal: po.total, receivedValue: D(received), billedTotal: D(billed),
    billedNotYetReceived: billed > received ? D(billed - received) : D(0n),
    receivedNotYetBilled: received > billed ? D(received - billed) : D(0n),
    overBilled: billed > micro(po.total) || billed > received,
    otherCurrencyBills: bills.filter((b) => b.currencyCode !== po.currencyCode), bills: same, lines,
   };
  });
 }

 /** Legacy-compatible supplier batch checks. This runs inside the receiving transaction, before any GRN or stock write. */
 private async validateSupplierBatches(
  tx: Tx,
  tenantId: string,
  po: { supplier: { id: string; code: string | null; name: string; reusesBatchCodes: boolean }; items: Array<{ id: string; productId: string | null; productName: string }> },
  asked: Map<string, { qty: bigint; expiryAt?: string; supplierLot?: string }>,
  receivedAt: Date,
 ): Promise<Array<{ level: 'info' | 'warn'; kind: string; message: string }>> {
  const warnings: Array<{ level: 'info' | 'warn'; kind: string; message: string }> = [];
  const supplierRef = po.supplier.code ?? po.supplier.name;
  const seenExact = new Set<string>();
  const seenCode = new Map<string, string>();
  const day = (d: Date | null | undefined) => d ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString().slice(0, 10) : '';
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();
  const real = (s: string) => !!s && !['UNTRACKED', 'OPENING', 'ADJUSTMENT', 'LOCAL'].includes(normalize(s));
  const items = po.items.filter((i) => asked.has(i.id) && asked.get(i.id)!.qty > 0n);
  for (const item of items) {
   if (!item.productId) continue;
   const product = await tx.product.findFirst({ where: { tenantId, id: item.productId }, select: { id: true, name: true, tracksLots: true, shelfLifeDays: true } });
   if (!product) throw new NotFoundException(`${item.productName} not found`);
   const input = asked.get(item.id)!;
   const code = (input.supplierLot ?? '').trim();
   if (product.tracksLots && !code) throw new BadRequestException(`Enter the supplier batch number for ${product.name}`);
   if (product.tracksLots && !input.expiryAt) throw new BadRequestException(`Enter the expiry date for ${product.name}`);
   if (input.expiryAt) {
    const expiry = new Date(input.expiryAt);
    if (!Number.isFinite(expiry.getTime())) throw new BadRequestException(`${product.name} has an invalid expiry date`);
    if (day(expiry) < day(receivedAt)) throw new BadRequestException(`${product.name} has already expired. Reject it instead.`);
   }
   if (!real(code)) continue;
   const expiryDay = input.expiryAt ? day(new Date(input.expiryAt)) : '';
   const localKey = `${item.productId}|${normalize(code)}`;
   const priorExpiry = seenCode.get(localKey);
   if (priorExpiry !== undefined && priorExpiry !== expiryDay && !po.supplier.reusesBatchCodes) {
    throw new BadRequestException(`${product.name} has batch ${code} on two receipt lines with different expiry dates. One batch has one expiry date.`);
   }
   seenCode.set(localKey, expiryDay);
   const exactKey = `${item.id}|${normalize(code)}|${expiryDay}`;
   if (seenExact.has(exactKey)) throw new BadRequestException(`${product.name} appears twice with the same batch number and expiry date. Combine the quantities into one line.`);
   seenExact.add(exactKey);
   const priorRows = await tx.stockLot.findMany({
    where: { tenantId, productId: item.productId, supplierRef, parentId: null },
    orderBy: { receivedAt: 'asc' }, select: { no: true, receivedAt: true, expiryAt: true, supplierLot: true },
   });
   const prior = priorRows.filter((l) => normalize(l.supplierLot ?? '') === normalize(code));
   if (!prior.length) continue;
   const different = prior.filter((l) => day(l.expiryAt) !== expiryDay);
   const latest = prior[prior.length - 1];
   const latestLabel = `${latest.no}, received ${latest.receivedAt.toISOString().slice(0, 10)}`;
   if (po.supplier.reusesBatchCodes) {
    if (different.length) warnings.push({ level: 'info', kind: 'supplier-code-reuse', message: `Supplier batch ${code} was previously received with a different expiry (${latestLabel}). This supplier is configured to reuse batch codes; verify the printed expiry.` });
    else warnings.push({ level: 'info', kind: 'same-batch', message: `Supplier batch ${code} was previously received (${latestLabel}). This delivery continues the same batch.` });
   } else if (different.length) {
    const old = different[different.length - 1];
    const oldExpiry = old.expiryAt ? day(old.expiryAt) : 'no expiry date';
    throw new BadRequestException(`Batch ${code} was already received (${old.no}, ${old.receivedAt.toISOString().slice(0, 10)}) with ${oldExpiry}; this delivery has ${expiryDay || 'no expiry date'}. One batch has one expiry date. Check the batch number and date.`);
   } else {
    const gap = Math.floor((receivedAt.getTime() - latest.receivedAt.getTime()) / 86_400_000);
    warnings.push({ level: gap > 90 ? 'warn' : 'info', kind: gap > 90 ? 'possible-code-reuse' : 'same-batch', message: gap > 90 ? `Batch ${code} was last received ${gap} days ago (${latestLabel}). Confirm the supplier has not reused the code.` : `Batch ${code} was previously received (${latestLabel}); this delivery continues the same batch.` });
   }
  }
  return warnings;
 }

 private async lock(tx: Tx, tenantId: string, id: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:po:${id}`}))`;
 }
 private async resolveFx(tx: Tx, tenantId: string, from: string, to: string, at: Date) {
  const row = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: from, toCurrencyCode: to, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
  if (row) return row.rate;
  const inverse = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: to, toCurrencyCode: from, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
  if (inverse) return new Prisma.Decimal(1).div(inverse.rate);
  throw new BadRequestException(`No effective exchange rate found for ${from}/${to}`);
 }
 private isUnique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002'; }
}
