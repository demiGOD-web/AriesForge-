import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { ApproveCountDto, RecountDto, RejectCountDto } from './dto/review-count.dto';
import { CountAccess, accessFor, canDecide, canSee, placeAllowed } from './count-access';
import { judge, limitsOf, money, valueOf } from './count-policy';
import { auditorIds } from './count-spot';
import { CountRequest, fromMicro, micro, parseCountPayload } from './sync-count.parse';

const DOWN = ['ISSUE', 'TRANSFER_OUT'];
const LIST_LIMIT = 100;
/** A count older than this is not approved: too much may have happened since. It is sent back for a recount. */
export const MAX_COUNT_AGE_MS = 7 * 86_400_000;

type Move = { productId: string; warehouseId: string; movementType: string; quantity: unknown; occurredAt: Date };
type Tx = Parameters<Parameters<TenantPrismaService['run']>[1]>[0];

function onHandOf(moves: Move[]): bigint {
  return moves.reduce((sum, m) => (DOWN.includes(m.movementType) ? sum - micro(m.quantity) : sum + micro(m.quantity)), 0n);
}

/** When the count was taken. A device clock that runs fast is capped at the moment the server received the count. */
function countTime(clientTime: Date, receivedAt: Date): number {
  return Math.min(clientTime.getTime(), receivedAt.getTime());
}

/**
 * Review of stock counts sent by devices. A count never changes stock on its own: a person with the right job approves it,
 * and only then one stock movement is posted. Items and locations are matched by code (product SKU, warehouse code).
 *
 * The difference is measured against the stock the server held WHEN THE COUNT WAS TAKEN, not against stock now, so sales and
 * deliveries that happened afterwards are kept. Who may see or decide a count depends on their job and the places they are
 * assigned to (see count-access.ts).
 */
@Injectable()
export class SyncCountsService {
  constructor(private readonly db: TenantPrismaService) {}

  private async access(tx: Tx, p: TenantPrincipal): Promise<CountAccess> {
    const m = await tx.tenantMembership.findFirst({
      where: { tenantId: p.tenantId, userId: p.userId, isActive: true },
      select: { jobRole: true, locations: { select: { warehouseId: true } } },
    });
    return accessFor(p.role, m?.jobRole, (m?.locations ?? []).map((l: { warehouseId: string }) => l.warehouseId));
  }

  /** Counts waiting for a decision, oldest first, each with what approving it would do. Limited to the person's places. */
  async pending(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const a = await this.access(tx, p);
      if (!canSee(a)) throw new ForbiddenException('Your job cannot review stock counts.');
      let codeFilter: { payload: { path: string[]; equals: string } }[] | undefined;
      if (!a.allPlaces) {
        const mine = a.places.size ? await tx.warehouse.findMany({ where: { id: { in: [...a.places] } }, select: { code: true } }) : [];
        if (!mine.length) return [];
        codeFilter = mine.map((w: { code: string }) => ({ payload: { path: ['locationCode'], equals: w.code } }));
      }
      const spot = await auditorIds(tx, p.tenantId);
      const found = await tx.syncChange.findMany({
        // An auditor's count is a spot check: it never waits here for approval (see spotChecks).
        where: { entityType: 'STOCK_COUNT', op: 'CREATE', review: null, ...(spot.length ? { NOT: { userId: { in: spot } } } : {}), ...(codeFilter ? { OR: codeFilter } : {}) },
        orderBy: { serverSeq: 'asc' },
        take: LIST_LIMIT,
        select: { serverSeq: true, deviceId: true, userId: true, payload: true, clientTime: true, receivedAt: true },
      });
      const rows = found.filter((r: { userId: string }) => !spot.includes(r.userId));
      const parsed = rows.map((r) => ({ r, c: parseCountPayload(r.payload) }));
      const ok = parsed.flatMap((x) => (x.c.ok ? [x.c.value] : []));
      const products = ok.length ? await tx.product.findMany({ where: { sku: { in: [...new Set(ok.map((c) => c.itemCode))] }, isActive: true }, select: { id: true, sku: true, name: true, costPrice: true } }) : [];
      const limits = limitsOf(await tx.countPolicy.findUnique({ where: { tenantId: p.tenantId }, select: { smallLimit: true, financeLimit: true } }));
      const warehouses = ok.length ? await tx.warehouse.findMany({ where: { code: { in: [...new Set(ok.map((c) => c.locationCode))] }, isActive: true }, select: { id: true, code: true, name: true } }) : [];
      const moves: Move[] = products.length && warehouses.length
        ? await tx.stockMovement.findMany({ where: { productId: { in: products.map((x) => x.id) }, warehouseId: { in: warehouses.map((x) => x.id) } }, select: { productId: true, warehouseId: true, movementType: true, quantity: true, occurredAt: true } })
        : [];
      const out = [];
      for (const { r, c } of parsed) {
        const base = { serverSeq: Number(r.serverSeq), deviceId: r.deviceId, sentBy: r.userId, countedAt: r.clientTime, receivedAt: r.receivedAt };
        if (!c.ok) { if (a.allPlaces) out.push({ ...base, status: 'INVALID' as const, problem: c.reason }); continue; }
        const prod = products.find((x) => x.sku === c.value.itemCode);
        const wh = warehouses.find((x) => x.code === c.value.locationCode);
        if (!placeAllowed(a, wh?.id ?? null)) continue;
        if (!prod || !wh) {
          out.push({ ...base, status: 'UNMATCHED' as const, problem: !prod ? `No active product with code ${c.value.itemCode}.` : `No active warehouse with code ${c.value.locationCode}.`, itemCode: c.value.itemCode, locationCode: c.value.locationCode, counted: c.value.countedQty });
          continue;
        }
        const mine = moves.filter((m) => m.productId === prod.id && m.warehouseId === wh.id);
        const at = countTime(r.clientTime, r.receivedAt);
        const atCount = onHandOf(mine.filter((m) => m.occurredAt.getTime() <= at));
        const now = onHandOf(mine);
        const delta = micro(c.value.countedQty) - atCount;
        const shared = { ...base, itemCode: c.value.itemCode, locationCode: c.value.locationCode, counted: c.value.countedQty, reference: c.value.reference, countedBy: c.value.countedBy, product: { sku: prod.sku, name: prod.name }, warehouse: { code: wh.code, name: wh.name } };
        if (Date.now() - at > MAX_COUNT_AGE_MS) { out.push({ ...shared, status: 'BLOCKED' as const, problem: 'This count is more than 7 days old. Send it back for a recount.' }); continue; }
        if (now + delta < 0n) { out.push({ ...shared, status: 'BLOCKED' as const, problem: 'Stock was used after this count, so approving it would make stock negative. Send it back for a recount.' }); continue; }
        const value = valueOf(delta, prod.costPrice);
        const verdict = judge(limits, value);
        out.push({
          ...shared, status: 'READY' as const,
          value: money(value), small: verdict.small, needsFinance: verdict.needsFinance, canApprove: !verdict.needsFinance || a.caps.has('FINANCE'),
          serverAtCount: fromMicro(atCount), serverNow: fromMicro(now), change: fromMicro(delta),
          stockMovedSinceCount: mine.some((m) => m.occurredAt.getTime() > at),
        });
      }
      return out;
    });
  }

  /**
   * Counts made by auditors, newest first, each compared with what the server held at that moment and with the latest regular
   * count of the same item at the same place. Nothing here changes stock. Limited to the person's places.
   */
  async spotChecks(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const a = await this.access(tx, p);
      if (!canSee(a)) throw new ForbiddenException('Your job cannot see spot checks.');
      const spot = await auditorIds(tx, p.tenantId);
      if (!spot.length) return [];
      const rows = await tx.syncChange.findMany({
        where: { entityType: 'STOCK_COUNT', op: 'CREATE', userId: { in: spot } },
        orderBy: { serverSeq: 'desc' }, take: LIST_LIMIT,
        select: { serverSeq: true, userId: true, payload: true, clientTime: true, receivedAt: true },
      });
      const parsed = rows.flatMap((r: { serverSeq: bigint; userId: string; payload: unknown; clientTime: Date; receivedAt: Date }) => { const c = parseCountPayload(r.payload); return c.ok ? [{ r, c: c.value }] : []; });
      if (!parsed.length) return [];
      const products = await tx.product.findMany({ where: { sku: { in: [...new Set(parsed.map((x: { c: CountRequest }) => x.c.itemCode))] } }, select: { id: true, sku: true, name: true } });
      const warehouses = await tx.warehouse.findMany({ where: { code: { in: [...new Set(parsed.map((x: { c: CountRequest }) => x.c.locationCode))] } }, select: { id: true, code: true, name: true } });
      const moves: Move[] = products.length && warehouses.length
        ? await tx.stockMovement.findMany({ where: { productId: { in: products.map((x: { id: string }) => x.id) }, warehouseId: { in: warehouses.map((x: { id: string }) => x.id) } }, select: { productId: true, warehouseId: true, movementType: true, quantity: true, occurredAt: true } })
        : [];
      const regular = await tx.syncChange.findMany({
        where: { entityType: 'STOCK_COUNT', op: 'CREATE', NOT: { userId: { in: spot } }, OR: [...new Set(parsed.map((x: { c: CountRequest }) => x.c.locationCode))].map((c) => ({ payload: { path: ['locationCode'], equals: c } })) },
        orderBy: { serverSeq: 'desc' }, take: 2000,
        select: { payload: true, receivedAt: true, review: { select: { decision: true } } },
      });
      const regulars = regular.flatMap((x: { payload: unknown; receivedAt: Date; review: { decision: string } | null }) => { const c = parseCountPayload(x.payload); return c.ok ? [{ c: c.value, at: x.receivedAt, decision: x.review?.decision ?? 'WAITING' }] : []; });
      const out = [];
      for (const { r, c } of parsed) {
        const prod = products.find((x: { sku: string }) => x.sku === c.itemCode);
        const wh = warehouses.find((x: { code: string }) => x.code === c.locationCode);
        if (!prod || !wh || !placeAllowed(a, wh.id)) continue;
        const mine = moves.filter((m) => m.productId === prod.id && m.warehouseId === wh.id);
        const atCount = onHandOf(mine.filter((m) => m.occurredAt.getTime() <= countTime(r.clientTime, r.receivedAt)));
        const diff = micro(c.countedQty) - atCount;
        const last = regulars.find((x: { c: CountRequest; at: Date }) => x.c.itemCode === c.itemCode && x.c.locationCode === c.locationCode && x.at.getTime() <= r.receivedAt.getTime());
        out.push({
          serverSeq: Number(r.serverSeq), countedAt: r.clientTime, countedBy: c.countedBy, product: { sku: prod.sku, name: prod.name }, warehouse: { code: wh.code, name: wh.name },
          counted: c.countedQty, serverAtCount: fromMicro(atCount), difference: fromMicro(diff), matches: diff === 0n,
          lastRegular: last ? { counted: last.c.countedQty, decision: last.decision, at: last.at } : null,
        });
      }
      return out;
    });
  }

  async approve(p: TenantPrincipal, serverSeq: string, dto: ApproveCountDto) {
    const seq = this.seq(serverSeq);
    return this.db.runAudited(p.tenantId, p.userId, async (tx, audit) => {
      const a = await this.access(tx, p);
      if (!canDecide(a)) throw new ForbiddenException('Your job cannot approve stock counts.');
      const ch = await this.load(tx, seq, p.tenantId);
      if (ch.userId === p.userId && p.role !== 'OWNER') throw new ForbiddenException('Someone else must approve a count you sent.');
      const parsed = parseCountPayload(ch.payload);
      if (!parsed.ok) throw new BadRequestException(parsed.reason);
      const c: CountRequest = parsed.value;
      const [prod, wh] = await Promise.all([
        tx.product.findFirst({ where: { sku: c.itemCode, isActive: true }, select: { id: true, costPrice: true, tracksLots: true } }),
        tx.warehouse.findFirst({ where: { code: c.locationCode, isActive: true }, select: { id: true } }),
      ]);
      if (!prod || !wh) throw new BadRequestException('This count does not match a product and warehouse on the server.');
      if (!placeAllowed(a, wh.id)) throw new ForbiddenException('This count is for a place you are not assigned to.');
      // Stock of an item with sizes is kept per size; a count carries no size, so it must not be posted against "no size".
      if ((await tx.productVariant.count({ where: { tenantId: p.tenantId, productId: prod.id, isActive: true } })) > 0) throw new BadRequestException('This item has sizes. Counting by size is not supported yet.');
      if (prod.tracksLots) throw new BadRequestException('This item tracks lots. Counting by lot is not supported yet.');
      // Same lock as a normal stock movement, so a count and a sale cannot interleave.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${p.tenantId}:${wh.id}:${prod.id}:`}))`;
      const moves: Move[] = await tx.stockMovement.findMany({ where: { warehouseId: wh.id, productId: prod.id }, select: { productId: true, warehouseId: true, movementType: true, quantity: true, occurredAt: true } });
      const at = countTime(ch.clientTime, ch.receivedAt);
      if (Date.now() - at > MAX_COUNT_AGE_MS) throw new ConflictException('This count is more than 7 days old. Send it back for a recount.');
      const atCount = onHandOf(moves.filter((m) => m.occurredAt.getTime() <= at));
      const now = onHandOf(moves);
      const delta = micro(c.countedQty) - atCount;
      if (now + delta < 0n) throw new ConflictException('Stock was used after this count, so approving it would make stock negative. Send it back for a recount.');
      const limits = limitsOf(await tx.countPolicy.findUnique({ where: { tenantId: p.tenantId }, select: { smallLimit: true, financeLimit: true } }));
      if (judge(limits, valueOf(delta, prod.costPrice)).needsFinance && !a.caps.has('FINANCE')) {
        throw new ForbiddenException('This difference is above the limit. Someone with finance rights must approve it.');
      }
      let movementId: string | null = null;
      if (delta !== 0n) {
        const abs = delta < 0n ? -delta : delta;
        const m = await tx.stockMovement.create({
          data: {
            tenantId: p.tenantId, warehouseId: wh.id, productId: prod.id,
            // The stock ledger adds ADJUSTMENT and subtracts ISSUE, so a shortage is recorded as an issue.
            movementType: delta > 0n ? 'ADJUSTMENT' : 'ISSUE', quantity: fromMicro(abs),
            reference: `COUNT-${c.reference || ch.serverSeq.toString()}`.slice(0, 60),
            notes: `Stock count ${c.reference || ch.serverSeq.toString()}${c.countedBy ? ` by ${c.countedBy}` : ''}: counted ${c.countedQty}, server had ${fromMicro(atCount)} at count time`.slice(0, 200),
            createdBy: p.userId,
          },
          select: { id: true },
        });
        movementId = m.id;
      }
      const review = await this.decide(tx, p, ch.id, 'APPROVED', dto.note, movementId);
      audit.set({ serverSeq: Number(ch.serverSeq), change: fromMicro(delta), atCount: fromMicro(atCount), job: a.jobRole });
      return { id: review.id, serverSeq: Number(ch.serverSeq), decision: 'APPROVED' as const, stockMovementId: movementId, change: fromMicro(delta), serverHadAtCount: fromMicro(atCount), stockNow: fromMicro(now + delta), counted: c.countedQty };
    }, { action: 'SYNC_COUNT_APPROVED', entityType: 'SyncCountReview', entityId: (r) => r.id, metadata: (r) => ({ serverSeq: r.serverSeq, change: r.change, stockMovementId: r.stockMovementId }) });
  }

  async reject(p: TenantPrincipal, serverSeq: string, dto: RejectCountDto) {
    const seq = this.seq(serverSeq);
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const ch = await this.loadForDecision(tx, p, seq);
      const review = await this.decide(tx, p, ch.id, 'REJECTED', dto.note, null);
      return { id: review.id, serverSeq: Number(ch.serverSeq), decision: 'REJECTED' as const };
    }, { action: 'SYNC_COUNT_REJECTED', entityType: 'SyncCountReview', entityId: (r) => r.id, metadata: (r) => ({ serverSeq: r.serverSeq }) });
  }

  /** Send a count back: nothing is posted, the person who counted sees the note, and the count leaves the review list. */
  async recount(p: TenantPrincipal, serverSeq: string, dto: RecountDto) {
    const seq = this.seq(serverSeq);
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const ch = await this.loadForDecision(tx, p, seq);
      const review = await this.decide(tx, p, ch.id, 'RECOUNT', dto.note, null);
      return { id: review.id, serverSeq: Number(ch.serverSeq), decision: 'RECOUNT' as const };
    }, { action: 'SYNC_COUNT_RECOUNT', entityType: 'SyncCountReview', entityId: (r) => r.id, metadata: (r) => ({ serverSeq: r.serverSeq }) });
  }

  /** The caller's own counts and what became of them (for the person who counted). */
  async mine(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const rows = await tx.syncChange.findMany({
        where: { userId: p.userId, entityType: 'STOCK_COUNT', op: 'CREATE' },
        orderBy: { serverSeq: 'desc' },
        take: 50,
        select: { serverSeq: true, payload: true, clientTime: true, review: { select: { decision: true, note: true, decidedAt: true } } },
      });
      return rows.map((r) => {
        const c = parseCountPayload(r.payload);
        return {
          serverSeq: Number(r.serverSeq), countedAt: r.clientTime,
          reference: c.ok ? c.value.reference : '', itemCode: c.ok ? c.value.itemCode : '', locationCode: c.ok ? c.value.locationCode : '', counted: c.ok ? c.value.countedQty : null,
          status: r.review ? r.review.decision : ('WAITING' as const), note: r.review?.note ?? null, decidedAt: r.review?.decidedAt ?? null,
        };
      });
    });
  }

  /** Reject and recount: needs approval rights, and the count must belong to one of the person's places. */
  private async loadForDecision(tx: Tx, p: TenantPrincipal, seq: bigint) {
    const a = await this.access(tx, p);
    if (!canDecide(a)) throw new ForbiddenException('Your job cannot decide on stock counts.');
    const ch = await this.load(tx, seq, p.tenantId);
    if (!a.allPlaces) {
      const parsed = parseCountPayload(ch.payload);
      const wh = parsed.ok ? await tx.warehouse.findFirst({ where: { code: parsed.value.locationCode }, select: { id: true } }) : null;
      if (!placeAllowed(a, wh?.id ?? null)) throw new ForbiddenException('This count is for a place you are not assigned to.');
    }
    return ch;
  }

  private async decide(tx: Tx, p: TenantPrincipal, syncChangeId: string, decision: 'APPROVED' | 'REJECTED' | 'RECOUNT', note: string | undefined, stockMovementId: string | null) {
    try {
      return await tx.syncCountReview.create({
        data: { tenantId: p.tenantId, syncChangeId, decision, decidedBy: p.userId, note: note?.trim().slice(0, 200) || null, stockMovementId },
        select: { id: true },
      });
    } catch (e) {
      if (e && typeof e === 'object' && (e as { code?: string }).code === 'P2002') throw new ConflictException('This count has already been decided.');
      throw e;
    }
  }

  private seq(raw: string): bigint {
    if (!/^\d{1,15}$/.test(raw)) throw new BadRequestException('Not a valid count number.');
    return BigInt(raw);
  }

  private async load(tx: Tx, seq: bigint, tenantId: string) {
    const ch = await tx.syncChange.findFirst({
      where: { serverSeq: seq, entityType: 'STOCK_COUNT', op: 'CREATE' },
      select: { id: true, serverSeq: true, userId: true, payload: true, clientTime: true, receivedAt: true, review: { select: { id: true } } },
    });
    if (!ch) throw new NotFoundException('Count not found.');
    if (ch.review) throw new ConflictException('This count has already been decided.');
    if ((await auditorIds(tx, tenantId)).includes(ch.userId)) throw new BadRequestException('An auditor\'s count is a spot check. It is compared with the regular counts and never changes stock.');
    return ch;
  }
}
