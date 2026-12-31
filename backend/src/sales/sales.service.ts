import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreateReturnDto, CreateSaleDto, ListReturnsDto, ListSalesDto } from './dto/sale.dto';
import { Method, looksLikeCardNumber, percentToE8, priceLine, refundForLine, settle, show } from './sales-math';
import { availableCredit } from '../receivables/receivables-balance';
import { Tx, assignedPlaces, guard, isWide, loadPlace, mustUseSession } from './sales-context';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const SALE_INCLUDE = { lines: true, payments: true, session: { select: { id: true, no: true, tillId: true } } } as const;
const RETURN_INCLUDE = { lines: true } as const;
const SALES_TAXES = ['VAT', 'GST', 'SALES_TAX'] as const;

/**
 * Counter sales and returns. A sale is complete the moment it is saved: stock leaves the till's location through the ledger,
 * the payments are recorded, and nothing can be edited afterwards. A mistake is put right by a return, which a manager takes
 * and which pays money back from an open till session.
 */
class Quoted { constructor(readonly body: { total: string; subtotal: string; taxTotal: string; currencyCode: string }) {} }

@Injectable()
export class SalesService {
  constructor(private readonly db: TenantPrismaService, private readonly ledger: StockLedgerService, private readonly numbers: DocumentNumberService) {}

  async sales(p: TenantPrincipal, q: ListSalesDto = {}) {
    return this.db.run(p.tenantId, async (tx) => {
      const places = await assignedPlaces(tx, p);
      return tx.sale.findMany({
        where: {
          tenantId: p.tenantId,
          ...(q.sessionId ? { sessionId: q.sessionId } : {}), ...(q.customerId ? { customerId: q.customerId } : {}),
          ...(q.from || q.to ? { soldAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
          ...(p.role === 'STAFF' ? { soldBy: p.userId } : {}), ...(places ? { warehouseId: { in: places } } : {}),
        },
        include: SALE_INCLUDE, orderBy: [{ soldAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
      });
    });
  }

  async sale(p: TenantPrincipal, id: string) {
    const row = await this.db.run(p.tenantId, (tx) => tx.sale.findFirst({ where: { tenantId: p.tenantId, id }, include: { ...SALE_INCLUDE, returns: { include: RETURN_INCLUDE } } }));
    if (!row || (p.role === 'STAFF' && row.soldBy !== p.userId)) throw new NotFoundException('Sale not found');
    return row;
  }

  /** Prices a cart exactly as a sale would, then rolls back. Nothing is written. */
  async quoteSale(p: TenantPrincipal, dto: Omit<CreateSaleDto, 'payments' | 'clientRef'>) {
    try { await this.createSale(p, { ...dto, payments: [] } as CreateSaleDto, true); }
    catch (e) { if (e instanceof Quoted) return e.body; throw e; }
    throw new BadRequestException('Could not price this sale');
  }

  async createSale(p: TenantPrincipal, dto: CreateSaleDto, quoteOnly = false) {
    const { tenantId, userId } = p;
    if (dto.clientRef) {
      const prior = await this.db.run(tenantId, (tx) => tx.sale.findFirst({ where: { tenantId, clientRef: dto.clientRef }, include: SALE_INCLUDE }));
      if (prior) return this.replay(prior, p);
    }
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const session = await tx.tillSession.findFirst({ where: { tenantId, id: dto.sessionId }, include: { till: true } });
      if (!session) throw new NotFoundException('Till session not found');
      if (session.status !== 'OPEN') throw new ConflictException('This till session is closed');
      mustUseSession(session, p);
      if (dto.clientRef) {
        // Two copies of the same sale arriving together queue here; the second finds the first.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sale:${tenantId}:${dto.clientRef}`}))`;
        const again = await tx.sale.findFirst({ where: { tenantId, clientRef: dto.clientRef }, include: SALE_INCLUDE });
        if (again) return this.replay(again, p);
      }
      const now = new Date();
      const place = await loadPlace(tx, tenantId, session.till.warehouseId, now);
      if (dto.customerId && !(await tx.customer.findFirst({ where: { tenantId, id: dto.customerId }, select: { id: true } }))) throw new NotFoundException('Customer not found');

      const ids = [...new Set(dto.lines.map((l) => l.productId))];
      const [products, sizes, taxes] = await Promise.all([
        tx.product.findMany({ where: { tenantId, id: { in: ids }, isActive: true } }),
        tx.productVariant.findMany({ where: { tenantId, productId: { in: ids }, isActive: true } }),
        tx.taxConfiguration.findMany({
          where: { tenantId, countryCode: place.branch.countryCode, isActive: true, taxType: { in: [...SALES_TAXES] }, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
          orderBy: { effectiveFrom: 'desc' },
        }),
      ]);
      const taxByCode = new Map<string, Prisma.Decimal>();
      for (const t of taxes) if (!taxByCode.has(t.taxCode)) taxByCode.set(t.taxCode, t.rate);
      const onlyCode = taxByCode.size === 1 ? [...taxByCode.keys()][0] : null;

      const lines: Prisma.SaleLineCreateManyInput[] = [];
      const need = new Map<string, { productId: string; variantId: string | null; quantity: bigint; cost: Prisma.Decimal | null }>();
      let subtotal = 0n; let discountTotal = 0n; let taxTotal = 0n; let total = 0n;
      for (const l of dto.lines) {
        const product = products.find((x) => x.id === l.productId);
        if (!product) throw new NotFoundException(`Item ${l.productId} not found or switched off`);
        if (product.kind !== 'PRODUCT') throw new BadRequestException(`${product.name} is a material, not something that is sold`);
        const own = sizes.filter((s) => s.productId === product.id);
        const size = l.variantId ? own.find((s) => s.id === l.variantId) : undefined;
        if (own.length && !l.variantId) throw new BadRequestException(`Choose a size for ${product.name}`);
        if (l.variantId && !size) throw new BadRequestException(`That size does not belong to ${product.name} or is switched off`);
        const list = micro(size?.price ?? product.unitPrice);
        const changesPrice = l.unitPrice !== undefined || (l.discountPercent ?? 0) > 0;
        if (changesPrice && !isWide(p)) throw new ForbiddenException('Only a manager can change a price or give a discount');
        const unitPrice = l.unitPrice !== undefined ? micro(l.unitPrice) : list;
        if (unitPrice === 0n && l.unitPrice === undefined) throw new BadRequestException(`${product.name} has no price`);
        const code = l.taxCode ?? product.salesTaxCode ?? onlyCode;
        if (!code && taxByCode.size > 1) throw new BadRequestException(`Choose a tax code for ${product.name}: this country has more than one sales tax`);
        const rate = code ? taxByCode.get(code) : undefined;
        if (code && !rate) throw new BadRequestException(`Tax code ${code} is not an active sales tax for this branch's country`);
        const priced = guard(() => priceLine({
          quantity: micro(l.quantity), unitPrice, discountBp: BigInt(Math.round((l.discountPercent ?? 0) * 100)),
          taxPercentE8: rate ? percentToE8(rate) : 0n, inclusive: session.till.pricesIncludeTax, dp: place.dp,
        }));
        subtotal += priced.net; discountTotal += priced.discount; taxTotal += priced.tax; total += priced.total;
        const cost = size?.cost ?? product.costPrice ?? null;
        lines.push({
          tenantId, saleId: '', productId: product.id, variantId: size?.id ?? null, sku: product.sku, productName: product.name, variantLabel: size?.label ?? null,
          quantity: D(micro(l.quantity)), listPrice: D(list), unitPrice: D(unitPrice), discountAmount: D(priced.discount), taxCode: code ?? null,
          taxRate: rate ?? new Prisma.Decimal(0), taxAmount: D(priced.tax), lineNet: D(priced.net), lineTotal: D(priced.total), unitCost: cost,
        });
        const key = `${product.id}|${size?.id ?? ''}`;
        const have = need.get(key);
        if (have) have.quantity += micro(l.quantity); else need.set(key, { productId: product.id, variantId: size?.id ?? null, quantity: micro(l.quantity), cost });
      }

      if (quoteOnly) throw new Quoted({ total: show(total, place.dp), subtotal: show(subtotal, place.dp), taxTotal: show(taxTotal, place.dp), currencyCode: place.currencyCode });

      for (const pay of dto.payments) if (pay.reference && looksLikeCardNumber(pay.reference)) throw new BadRequestException('A payment reference must not contain a card number');
      const onAccount = dto.payments.find((x) => x.method === 'ACCOUNT');
      if (onAccount) {
        if (!dto.customerId) throw new BadRequestException('Choose the customer: a sale on account needs one');
        if (place.currencyCode !== place.baseCurrencyCode) throw new BadRequestException("Sales on account are made in the company's base currency");
        // Anyone selling to this customer on account waits here, so two tills cannot both use the last of the credit.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${tenantId}:${dto.customerId}`}))`;
        const room = await availableCredit(tx, tenantId, dto.customerId);
        if (room === null) throw new BadRequestException('This customer has no credit account');
        if (micro(onAccount.amount) > room) throw new BadRequestException(`This is over the customer's credit limit: ${show(room > 0n ? room : 0n, place.dp)} is available`);
      }
      const paid = guard(() => settle(total, dto.payments.map((x) => ({ method: x.method as Method, amount: micro(x.amount), reference: x.reference?.trim() || null })), place.dp));

      const no = (await this.numbers.issue(tx, tenantId, 'SALE')).number;
      const sale = await tx.sale.create({
        data: {
          tenantId, no, clientRef: dto.clientRef ?? null, sessionId: session.id, branchId: place.branch.id, warehouseId: session.till.warehouseId, customerId: dto.customerId ?? null,
          currencyCode: place.currencyCode, baseCurrencyCode: place.baseCurrencyCode, exchangeRateToBase: place.fx, pricesIncludeTax: session.till.pricesIncludeTax,
          subtotal: D(subtotal), discountTotal: D(discountTotal), taxTotal: D(taxTotal), total: D(total), changeGiven: D(paid.change),
          baseTotal: D(total).mul(place.fx).toDecimalPlaces(6), notes: dto.notes?.trim(), soldBy: userId, soldAt: now,
        },
      });
      // Lines and payments go in as plain rows: a nested create is ambiguous because lines reference the item and the size, both with the company id.
      await tx.saleLine.createMany({ data: lines.map((l) => ({ ...l, saleId: sale.id })) });
      await tx.salePayment.createMany({ data: paid.payments.map((x) => ({ tenantId, saleId: sale.id, method: x.method, amount: D(x.amount), tendered: D(x.tendered), reference: x.reference })) });

      // Stock leaves in a fixed order (item, then size) so two sales at once can never wait on each other in a circle.
      for (const n of [...need.values()].sort((a, b) => (a.productId + a.variantId).localeCompare(b.productId + b.variantId))) {
        await this.ledger.postMany(tx, tenantId, userId, { warehouseId: session.till.warehouseId, productId: n.productId, variantId: n.variantId, movementType: 'ISSUE', quantity: D(n.quantity), unitCost: n.cost, reference: no, occurredAt: now });
      }
      return tx.sale.findFirstOrThrow({ where: { tenantId, id: sale.id }, include: SALE_INCLUDE });
    }, { action: 'SALE_RECORDED', entityType: 'Sale', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, sessionId: r.sessionId, total: r.total.toString(), currencyCode: r.currencyCode, lines: r.lines.length }) });
  }

  async saleReturns(p: TenantPrincipal, q: ListReturnsDto = {}) {
    return this.db.run(p.tenantId, (tx) => tx.saleReturn.findMany({
      where: { tenantId: p.tenantId, ...(q.saleId ? { saleId: q.saleId } : {}), ...(q.sessionId ? { sessionId: q.sessionId } : {}) },
      include: RETURN_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
    }));
  }

  async saleReturn(tenantId: string, id: string) {
    const row = await this.db.run(tenantId, (tx) => tx.saleReturn.findFirst({ where: { tenantId, id }, include: RETURN_INCLUDE }));
    if (!row) throw new NotFoundException('Return not found');
    return row;
  }

  async createReturn(p: TenantPrincipal, dto: CreateReturnDto) {
    const { tenantId, userId } = p;
    if (dto.clientRef) {
      const prior = await this.db.run(tenantId, (tx) => tx.saleReturn.findFirst({ where: { tenantId, clientRef: dto.clientRef }, include: RETURN_INCLUDE }));
      if (prior) return prior;
    }
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const sale = await tx.sale.findFirst({ where: { tenantId, id: dto.saleId }, include: { lines: true } });
      if (!sale) throw new NotFoundException('Sale not found');
      const session = await tx.tillSession.findFirst({ where: { tenantId, id: dto.sessionId }, include: { till: true } });
      if (!session) throw new NotFoundException('Till session not found');
      if (session.status !== 'OPEN') throw new ConflictException('Refunds are paid out of an open till session');
      mustUseSession(session, p);
      // Returns of the same sale queue here, so two cannot both refund the same goods.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`salereturn:${tenantId}:${sale.id}`}))`;
      if (dto.clientRef) {
        const again = await tx.saleReturn.findFirst({ where: { tenantId, clientRef: dto.clientRef }, include: RETURN_INCLUDE });
        if (again) return again;
      }
      const place = await loadPlace(tx, tenantId, session.till.warehouseId, new Date());
      if (place.currencyCode !== sale.currencyCode) throw new BadRequestException('Refund at a till that uses the same currency as the sale');
      const before = await tx.saleReturnLine.groupBy({ by: ['saleLineId'], where: { tenantId, saleLineId: { in: sale.lines.map((l) => l.id) } }, _sum: { quantity: true, amount: true } });
      const seen = new Set<string>();
      const rows: Prisma.SaleReturnLineCreateManyInput[] = [];
      const back: Array<{ productId: string; variantId: string | null; quantity: Prisma.Decimal; cost: Prisma.Decimal | null; expiryAt: Date | null }> = [];
      let refundTotal = 0n;
      for (const l of dto.lines) {
        if (seen.has(l.saleLineId)) throw new BadRequestException('Each sale line can appear once in a return: add the quantities together');
        seen.add(l.saleLineId);
        const line = sale.lines.find((x) => x.id === l.saleLineId);
        if (!line) throw new BadRequestException('That line is not on this sale');
        const prior = before.find((b) => b.saleLineId === line.id);
        const qty = micro(l.quantity);
        const amount = guard(() => refundForLine({ lineTotal: micro(line.lineTotal), lineQty: micro(line.quantity), returnedQty: micro(prior?._sum.quantity ?? 0), refundedAmount: micro(prior?._sum.amount ?? 0), qty, dp: place.dp }));
        refundTotal += amount;
        rows.push({ tenantId, returnId: '', saleLineId: line.id, quantity: D(qty), disposition: l.disposition, amount: D(amount) });
        if (l.disposition === 'RESTOCK') back.push({ productId: line.productId, variantId: line.variantId, quantity: D(qty), cost: line.unitCost, expiryAt: l.expiryAt ? new Date(l.expiryAt) : null });
      }
      if (refundTotal <= 0n) throw new BadRequestException('There is nothing to pay back');
      if (dto.refundMethod === 'ACCOUNT') {
        if (!sale.customerId) throw new BadRequestException('This sale has no customer, so it cannot be credited to an account');
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${tenantId}:${sale.customerId}`}))`;
        const [paidOn, creditedBefore] = await Promise.all([
          tx.salePayment.aggregate({ where: { tenantId, saleId: sale.id, method: 'ACCOUNT' }, _sum: { amount: true } }),
          tx.saleReturn.aggregate({ where: { tenantId, saleId: sale.id, refundMethod: 'ACCOUNT' }, _sum: { refundTotal: true } }),
        ]);
        if (micro(creditedBefore._sum.refundTotal ?? 0) + refundTotal > micro(paidOn._sum.amount ?? 0)) throw new BadRequestException('Only what was sold on account can be credited back to the account: refund the rest another way');
      }
      const no = (await this.numbers.issue(tx, tenantId, 'RETURN')).number;
      const ret = await tx.saleReturn.create({ data: { tenantId, no, clientRef: dto.clientRef ?? null, saleId: sale.id, sessionId: session.id, reason: dto.reason.trim(), refundMethod: dto.refundMethod, refundTotal: D(refundTotal), processedBy: userId } });
      await tx.saleReturnLine.createMany({ data: rows.map((r) => ({ ...r, returnId: ret.id })) });
      if (dto.refundMethod === 'CASH') {
        // The refund is already counted in the books above, so the drawer must not go below zero.
        const have = await this.cashInDrawer(tx, tenantId, session);
        if (have < 0n) throw new BadRequestException('There is not enough cash in the drawer for this refund: refund another way or put cash in first');
      }
      for (const b of back.sort((x, y) => (x.productId + x.variantId).localeCompare(y.productId + y.variantId))) {
        await this.ledger.postMany(tx, tenantId, userId, {
          warehouseId: session.till.warehouseId, productId: b.productId, variantId: b.variantId, movementType: 'RECEIPT', quantity: b.quantity,
          unitCost: b.cost, reference: no, notes: `Returned from sale ${sale.no}`, expiryAt: b.expiryAt, lot: { sourceRef: no },
        });
      }
      return tx.saleReturn.findFirstOrThrow({ where: { tenantId, id: ret.id }, include: RETURN_INCLUDE });
    }, { action: 'SALE_RETURNED', entityType: 'SaleReturn', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, saleId: r.saleId, refundMethod: r.refundMethod, refundTotal: r.refundTotal.toString(), lines: r.lines.length }) });
  }

  /** Someone sent the same sale again. The one already recorded is the answer, but only to the person who made it or a manager. */
  private replay<T extends { soldBy: string }>(row: T, p: TenantPrincipal): T {
    if (!isWide(p) && row.soldBy !== p.userId) throw new ConflictException('That clientRef is already used');
    return row;
  }

  private async cashInDrawer(tx: Tx, tenantId: string, session: { id: string; openingFloat: Prisma.Decimal }) {
    const [pays, refunds, moves] = await Promise.all([
      tx.salePayment.findMany({ where: { tenantId, method: 'CASH', sale: { sessionId: session.id } }, select: { amount: true } }),
      tx.saleReturn.findMany({ where: { tenantId, sessionId: session.id, refundMethod: 'CASH' }, select: { refundTotal: true } }),
      tx.tillCashMovement.findMany({ where: { tenantId, sessionId: session.id }, select: { kind: true, amount: true } }),
    ]);
    let cash = micro(session.openingFloat);
    for (const x of pays) cash += micro(x.amount);
    for (const x of refunds) cash -= micro(x.refundTotal);
    for (const m of moves) cash += m.kind === 'PAID_IN' ? micro(m.amount) : -micro(m.amount);
    return cash;
  }
}
