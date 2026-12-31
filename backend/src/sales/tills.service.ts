import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CashMovementDto, CloseSessionDto, CreateTillDto, ListSessionsDto, OpenSessionDto, UpdateTillDto } from './dto/till.dto';
import { Method, METHODS, expectedByMethod, isWholeUnits, show } from './sales-math';
import { Tx, assignedPlaces, isWide, loadPlace, mustUseSession } from './sales-context';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const SESSION_INCLUDE = { till: { select: { id: true, code: true, name: true, warehouseId: true, pricesIncludeTax: true } }, counts: true } as const;
const lockKey = (tenantId: string, tillId: string) => `till:${tenantId}:${tillId}`;

/**
 * Tills and their sessions. A session is one shift: it opens with a cash float, collects sales and returns, takes cash in and out,
 * and closes by counting each payment method against what the books expect. The books are never changed to fit the count:
 * the difference is recorded, and closing with a difference needs a note.
 */
@Injectable()
export class TillsService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  async tills(p: TenantPrincipal, includeInactive = false) {
    return this.db.run(p.tenantId, async (tx) => {
      const places = await assignedPlaces(tx, p);
      const rows = await tx.till.findMany({
        where: { tenantId: p.tenantId, ...(includeInactive ? {} : { isActive: true }), ...(places ? { warehouseId: { in: places } } : {}) },
        include: { warehouse: { select: { id: true, code: true, name: true, type: true } } },
        orderBy: { code: 'asc' },
      });
      const open = await tx.tillSession.findMany({ where: { tenantId: p.tenantId, status: 'OPEN', tillId: { in: rows.map((r) => r.id) } }, select: { id: true, tillId: true, no: true, openedBy: true, openedAt: true } });
      return rows.map((t) => ({ ...t, openSession: open.find((s) => s.tillId === t.id) ?? null }));
    });
  }

  async createTill(tenantId: string, userId: string, dto: CreateTillDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: dto.warehouseId, isActive: true }, select: { id: true, type: true } });
      if (!warehouse) throw new NotFoundException('Location not found');
      if (warehouse.type === 'QC_WAREHOUSE') throw new BadRequestException('A quality-control warehouse holds stock back; it cannot have a till');
      const code = dto.code.trim().toUpperCase();
      if (await tx.till.findFirst({ where: { tenantId, code }, select: { id: true } })) throw new ConflictException(`A till with code ${code} already exists`);
      return tx.till.create({ data: { tenantId, warehouseId: warehouse.id, code, name: dto.name.trim(), pricesIncludeTax: dto.pricesIncludeTax ?? true } });
    }, { action: 'TILL_CREATED', entityType: 'Till', entityId: (r) => r.id, metadata: (r) => ({ code: r.code, warehouseId: r.warehouseId, pricesIncludeTax: r.pricesIncludeTax }) });
  }

  async updateTill(tenantId: string, userId: string, id: string, dto: UpdateTillDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const till = await tx.till.findFirst({ where: { tenantId, id } });
      if (!till) throw new NotFoundException('Till not found');
      if (dto.isActive === false && (await tx.tillSession.findFirst({ where: { tenantId, tillId: id, status: 'OPEN' }, select: { id: true } }))) {
        throw new ConflictException('Close the open session before switching this till off');
      }
      if (dto.pricesIncludeTax !== undefined && dto.pricesIncludeTax !== till.pricesIncludeTax && (await tx.tillSession.findFirst({ where: { tenantId, tillId: id, status: 'OPEN' }, select: { id: true } }))) {
        throw new ConflictException('Close the open session before changing how this till treats tax');
      }
      return tx.till.update({ where: { id }, data: { name: dto.name?.trim(), isActive: dto.isActive, pricesIncludeTax: dto.pricesIncludeTax } });
    }, { action: 'TILL_UPDATED', entityType: 'Till', entityId: (r) => r.id, metadata: (r) => ({ code: r.code, isActive: r.isActive, pricesIncludeTax: r.pricesIncludeTax }) });
  }

  /** Quantities only (no costs) at one till's location, so a cashier can see what is sellable. */
  async tillStock(p: TenantPrincipal, id: string) {
    return this.db.run(p.tenantId, async (tx) => {
      const till = await tx.till.findFirst({ where: { tenantId: p.tenantId, id, isActive: true } });
      if (!till) throw new NotFoundException('Till not found');
      const places = await assignedPlaces(tx, p);
      if (places && !places.includes(till.warehouseId)) throw new ForbiddenException('You are not assigned to this till\'s location');
      const groups = await tx.stockMovement.groupBy({ by: ['productId', 'variantId', 'movementType'], where: { tenantId: p.tenantId, warehouseId: till.warehouseId }, _sum: { quantity: true } });
      const rows = new Map<string, { productId: string; variantId: string | null; quantity: number }>();
      for (const g of groups) {
        const key = `${g.productId}|${g.variantId ?? ''}`;
        const row = rows.get(key) ?? { productId: g.productId, variantId: g.variantId, quantity: 0 };
        const qty = Number(g._sum.quantity ?? 0);
        row.quantity += g.movementType === 'ISSUE' || g.movementType === 'TRANSFER_OUT' ? -qty : qty;
        rows.set(key, row);
      }
      return [...rows.values()];
    });
  }

  async openSession(p: TenantPrincipal, dto: OpenSessionDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const till = await tx.till.findFirst({ where: { tenantId: p.tenantId, id: dto.tillId, isActive: true } });
      if (!till) throw new NotFoundException('Till not found');
      const places = await assignedPlaces(tx, p);
      if (places && !places.includes(till.warehouseId)) throw new ForbiddenException('You are not assigned to this till\'s location');
      const place = await loadPlace(tx, p.tenantId, till.warehouseId, new Date());
      const float = micro(dto.openingFloat);
      if (!isWholeUnits(float, place.dp)) throw new BadRequestException(`The opening float cannot be smaller than the currency's smallest unit (${show(10n ** BigInt(6 - place.dp), place.dp)})`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(p.tenantId, till.id)}))`;
      const open = await tx.tillSession.findFirst({ where: { tenantId: p.tenantId, tillId: till.id, status: 'OPEN' }, select: { no: true } });
      if (open) throw new ConflictException(`This till already has an open session (${open.no})`);
      const no = (await this.numbers.issue(tx, p.tenantId, 'TILL_SESSION')).number;
      const created = await tx.tillSession.create({ data: { tenantId: p.tenantId, tillId: till.id, no, openingFloat: D(float), openedBy: p.userId } });
      return tx.tillSession.findFirstOrThrow({ where: { tenantId: p.tenantId, id: created.id }, include: SESSION_INCLUDE });
    }, { action: 'TILL_SESSION_OPENED', entityType: 'TillSession', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, tillId: r.tillId, openingFloat: r.openingFloat.toString() }) });
  }

  async sessions(p: TenantPrincipal, q: ListSessionsDto = {}) {
    return this.db.run(p.tenantId, (tx) => tx.tillSession.findMany({
      where: { tenantId: p.tenantId, ...(q.tillId ? { tillId: q.tillId } : {}), ...(q.status ? { status: q.status } : {}), ...(isWide(p) || p.role !== 'STAFF' ? {} : { openedBy: p.userId }) },
      include: { till: { select: { id: true, code: true, name: true } } },
      orderBy: [{ openedAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
    }));
  }

  /** One session with what the books expect right now, per payment method. For an open session this is the live drawer. */
  async session(p: TenantPrincipal, id: string) {
    return this.db.run(p.tenantId, async (tx) => {
      const session = await tx.tillSession.findFirst({ where: { tenantId: p.tenantId, id }, include: SESSION_INCLUDE });
      if (!session || (p.role === 'STAFF' && session.openedBy !== p.userId)) throw new NotFoundException('Till session not found');
      const { expected, active } = await this.expectation(tx, p.tenantId, session);
      const totals = await tx.sale.aggregate({ where: { tenantId: p.tenantId, sessionId: id }, _count: { _all: true }, _sum: { total: true } });
      return {
        ...session,
        summary: { expected: Object.fromEntries(METHODS.map((m) => [m, fromMicro(expected[m])])), mustCount: active, sales: totals._count._all, salesTotal: totals._sum.total ?? new Prisma.Decimal(0) },
      };
    });
  }

  async cashMovement(p: TenantPrincipal, id: string, dto: CashMovementDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const session = await tx.tillSession.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!session) throw new NotFoundException('Till session not found');
      if (session.status !== 'OPEN') throw new ConflictException('This till session is closed');
      mustUseSession(session, p);
      const place = await this.placeOf(tx, p.tenantId, session.tillId);
      const amount = micro(dto.amount);
      if (!isWholeUnits(amount, place.dp)) throw new BadRequestException(`An amount cannot be smaller than the currency's smallest unit (${show(10n ** BigInt(6 - place.dp), place.dp)})`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(p.tenantId, session.tillId)}))`;
      if (dto.kind !== 'PAID_IN') {
        const { expected } = await this.expectation(tx, p.tenantId, session);
        if (expected.CASH < amount) throw new BadRequestException(`There is only ${show(expected.CASH, place.dp)} in the drawer`);
      }
      return tx.tillCashMovement.create({ data: { tenantId: p.tenantId, sessionId: session.id, kind: dto.kind, amount: D(amount), reason: dto.reason.trim(), createdBy: p.userId } });
    }, { action: 'TILL_CASH_MOVED', entityType: 'TillCashMovement', entityId: (r) => r.id, metadata: (r) => ({ sessionId: r.sessionId, kind: r.kind, amount: r.amount.toString() }) });
  }

  async closeSession(p: TenantPrincipal, id: string, dto: CloseSessionDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const session = await tx.tillSession.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!session) throw new NotFoundException('Till session not found');
      if (session.status !== 'OPEN') throw new ConflictException('This till session is already closed');
      mustUseSession(session, p);
      const place = await this.placeOf(tx, p.tenantId, session.tillId);
      // No sale or refund can slip in between reading the books and closing.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(p.tenantId, session.tillId)}))`;
      const { expected, active } = await this.expectation(tx, p.tenantId, session);
      const counted = new Map<Method, bigint>();
      for (const c of dto.counts) {
        const m = c.method as Method;
        if (m === 'ACCOUNT') throw new BadRequestException('Sales on account are a debt, not money: there is nothing to count');
        if (counted.has(m)) throw new BadRequestException(`Count ${m.toLowerCase()} once`);
        const v = micro(c.counted);
        if (!isWholeUnits(v, place.dp)) throw new BadRequestException(`A count cannot be smaller than the currency's smallest unit (${show(10n ** BigInt(6 - place.dp), place.dp)})`);
        counted.set(m, v);
      }
      const missing = active.filter((m) => !counted.has(m));
      if (missing.length) throw new BadRequestException(`Count everything that was used: ${missing.map((m) => m.toLowerCase()).join(', ')}`);
      const rows = [...counted.entries()].map(([method, c]) => ({ tenantId: p.tenantId, sessionId: session.id, method, expected: D(expected[method]), counted: D(c), difference: D(c - expected[method]) }));
      const off = rows.some((r) => !r.difference.isZero());
      if (off && !dto.notes?.trim()) throw new BadRequestException('Something counted differs from what the books expect: say why in the notes');
      const closed = await tx.tillSession.updateMany({ where: { tenantId: p.tenantId, id: session.id, status: 'OPEN' }, data: { status: 'CLOSED', closedBy: p.userId, closedAt: new Date(), closingNotes: dto.notes?.trim() } });
      if (closed.count !== 1) throw new ConflictException('This till session changed while it was being closed');
      await tx.tillSessionCount.createMany({ data: rows });
      return tx.tillSession.findFirstOrThrow({ where: { tenantId: p.tenantId, id: session.id }, include: SESSION_INCLUDE });
    }, {
      action: 'TILL_SESSION_CLOSED', entityType: 'TillSession', entityId: (r) => r.id,
      metadata: (r) => ({ no: r.no, differences: Object.fromEntries(r.counts.filter((c) => !c.difference.isZero()).map((c) => [c.method, c.difference.toString()])) }),
    });
  }

  /** Everything the books say about a session's money, per payment method. */
  private async expectation(tx: Tx, tenantId: string, session: { id: string; openingFloat: Prisma.Decimal }) {
    const [payments, refunds, movements] = await Promise.all([
      tx.salePayment.findMany({ where: { tenantId, sale: { sessionId: session.id } }, select: { method: true, amount: true } }),
      tx.saleReturn.findMany({ where: { tenantId, sessionId: session.id }, select: { refundMethod: true, refundTotal: true } }),
      tx.tillCashMovement.findMany({ where: { tenantId, sessionId: session.id }, select: { kind: true, amount: true } }),
    ]);
    return expectedByMethod({
      openingFloat: micro(session.openingFloat),
      payments: payments.map((x) => ({ method: x.method as Method, amount: micro(x.amount) })),
      refunds: refunds.map((x) => ({ method: x.refundMethod as Method, amount: micro(x.refundTotal) })),
      movements: movements.map((x) => ({ kind: x.kind, amount: micro(x.amount) })),
    });
  }

  private async placeOf(tx: Tx, tenantId: string, tillId: string) {
    const till = await tx.till.findFirst({ where: { tenantId, id: tillId }, select: { warehouseId: true } });
    if (!till) throw new NotFoundException('Till not found');
    return loadPlace(tx, tenantId, till.warehouseId, new Date());
  }
}
