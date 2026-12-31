import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ItemKind, LotQuality, LotSource, Prisma, StockMovementType } from '@prisma/client';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { allocateFefo, defaultExpiry, isUsable } from './lot-math';

const OUT: string[] = ['ISSUE', 'TRANSFER_OUT'];
const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));

/** Facts about a lot that is created by an inflow. Only used for items that track lots. */
export type NewLotInfo = {
  source?: LotSource;
  sourceRef?: string | null;
  supplierRef?: string | null;
  supplierLot?: string | null;
  parentId?: string | null;
  quality?: LotQuality;
};

export type PostMovement = {
  warehouseId: string;
  productId: string;
  variantId?: string | null;
  movementType: StockMovementType;
  quantity: Prisma.Decimal;
  unitCost?: Prisma.Decimal | null;
  reference?: string | null;
  notes?: string | null;
  occurredAt?: Date;
  /**
   * Lot-tracked items only. In: put the stock into this existing lot (it must be at this place and be this item and size);
   * leave it out and a new lot is made. Out: take from this lot only; leave it out and the earliest-expiring usable lots are used.
   */
  lotId?: string | null;
  /** In, new lot: expiry date. Defaults to the received date plus the item's shelf life. */
  expiryAt?: Date | null;
  lot?: NewLotInfo;
};

/**
 * The one place that writes the stock ledger. Every feature that moves stock (manual movements, production, transfers,
 * later purchasing and sales) goes through it, so the same rules always apply: the item and place must exist and be active,
 * an item with sizes needs a size, nothing can be issued beyond what is on hand, and an item that tracks lots always moves
 * through a lot. A lot's quantity is never stored; it is the sum of the movements that carry its id.
 * Call it inside a tenant transaction.
 */
@Injectable()
export class StockLedgerService {
  constructor(private readonly numbers: DocumentNumberService) {}

  /** Posts one movement. For a lot-tracked issue that spans several lots this returns the first; use postMany to get them all. */
  async post(tx: Prisma.TransactionClient, tenantId: string, userId: string, m: PostMovement) {
    return (await this.postMany(tx, tenantId, userId, m))[0];
  }

  async postMany(tx: Prisma.TransactionClient, tenantId: string, userId: string, m: PostMovement) {
    // Serialises movements of the same item, size and place, so two issues cannot both pass the stock check.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${m.warehouseId}:${m.productId}:${m.variantId ?? ''}`}))`;
    const [warehouse, product] = await Promise.all([
      tx.warehouse.findFirst({ where: { tenantId, id: m.warehouseId, isActive: true } }),
      tx.product.findFirst({ where: { tenantId, id: m.productId, isActive: true } }),
    ]);
    if (!warehouse || !product) throw new NotFoundException('Warehouse or product not found');
    const sizes = await tx.productVariant.findMany({ where: { tenantId, productId: product.id, isActive: true }, select: { id: true } });
    if (sizes.length) {
      if (!m.variantId) throw new BadRequestException('Choose a size for this item');
      if (!sizes.some((s) => s.id === m.variantId)) throw new BadRequestException('That size does not belong to this item or is switched off');
    } else if (m.variantId) {
      throw new BadRequestException('This item has no sizes');
    }
    const variantId = m.variantId ?? null;
    if (m.quantity.lte(0)) throw new BadRequestException('Quantity must be greater than zero');
    const occurredAt = m.occurredAt ?? new Date();
    const base = { tenantId, warehouseId: warehouse.id, productId: product.id, variantId, movementType: m.movementType, unitCost: m.unitCost ?? null, reference: m.reference ?? undefined, notes: m.notes ?? undefined, occurredAt, createdBy: userId };
    const out = OUT.includes(m.movementType);

    if (!product.tracksLots) {
      if (m.lotId) throw new BadRequestException('This item does not track lots');
      if (out) {
        const onHand = await this.onHand(tx, tenantId, warehouse.id, product.id, variantId);
        if (onHand.lt(m.quantity)) throw new BadRequestException(`Insufficient stock of ${product.name} for this issue`);
      }
      return [await tx.stockMovement.create({ data: { ...base, quantity: m.quantity } })];
    }

    if (!out) {
      const lotId = m.lotId ?? (await this.createLot(tx, tenantId, { warehouseId: warehouse.id, product, variantId, m, occurredAt })).id;
      if (m.lotId) {
        const lot = await tx.stockLot.findFirst({ where: { tenantId, id: m.lotId }, select: { id: true, warehouseId: true, productId: true, variantId: true } });
        if (!lot || lot.warehouseId !== warehouse.id || lot.productId !== product.id || lot.variantId !== variantId) throw new BadRequestException('That lot is not this item and size at this place');
      }
      return [await tx.stockMovement.create({ data: { ...base, lotId, quantity: m.quantity } })];
    }

    // Out of a lot-tracked item: explicit lot, or first-expiry-first-out across the usable lots.
    const now = new Date();
    const lots = await tx.stockLot.findMany({ where: { tenantId, warehouseId: warehouse.id, productId: product.id, variantId, ...(m.lotId ? { id: m.lotId } : {}) } });
    if (m.lotId && lots.length === 0) throw new BadRequestException('That lot is not this item and size at this place');
    const bal = await this.lotBalances(tx, tenantId, lots.map((l) => l.id));
    const withBal = lots.map((l) => ({ ...l, balance: bal.get(l.id) ?? 0n }));
    const need = micro(m.quantity);
    let parts: Array<{ lot: (typeof withBal)[number]; qty: bigint }>;
    if (m.lotId) {
      const lot = withBal[0];
      if (lot.balance < need) throw new BadRequestException(`Lot ${lot.no} holds only ${fromMicro(lot.balance)}`);
      if (!isUsable(lot, now)) {
        // Writing off expired, held or rejected stock is allowed with a reason; sending it on or using it is not.
        if (m.movementType !== 'ISSUE') throw new BadRequestException(`Lot ${lot.no} is expired, on hold or rejected and cannot be sent`);
        if (!m.notes || !m.notes.trim()) throw new BadRequestException(`Lot ${lot.no} is expired, on hold or rejected: say why it is being issued`);
      }
      parts = [{ lot, qty: need }];
    } else {
      const r = allocateFefo(withBal, need, now);
      if (r.short > 0n) throw new BadRequestException(`Insufficient usable stock of ${product.name}: expired, held and rejected lots are not used`);
      parts = r.parts;
    }
    const rows = [];
    for (const p of parts) rows.push(await tx.stockMovement.create({ data: { ...base, lotId: p.lot.id, quantity: D(p.qty) } }));
    return rows;
  }

  /** Total on hand of an item and size at a place, whether or not it sits in lots. */
  async onHand(tx: Prisma.TransactionClient, tenantId: string, warehouseId: string, productId: string, variantId: string | null) {
    const groups = await tx.stockMovement.groupBy({ by: ['movementType'], where: { tenantId, warehouseId, productId, variantId }, _sum: { quantity: true } });
    return groups.reduce((s, g) => {
      const q = g._sum.quantity ?? new Prisma.Decimal(0);
      return s.add(OUT.includes(g.movementType) ? q.negated() : q);
    }, new Prisma.Decimal(0));
  }

  /** Quantity left in each lot (micro units): everything that came in minus everything that went out. */
  async lotBalances(tx: Prisma.TransactionClient, tenantId: string, lotIds: string[]): Promise<Map<string, bigint>> {
    const out = new Map<string, bigint>();
    if (!lotIds.length) return out;
    const groups = await tx.stockMovement.groupBy({ by: ['lotId', 'movementType'], where: { tenantId, lotId: { in: lotIds } }, _sum: { quantity: true } });
    for (const g of groups) {
      if (!g.lotId) continue;
      const q = micro(g._sum.quantity ?? new Prisma.Decimal(0));
      out.set(g.lotId, (out.get(g.lotId) ?? 0n) + (OUT.includes(g.movementType) ? -q : q));
    }
    return out;
  }

  private async createLot(tx: Prisma.TransactionClient, tenantId: string, a: { warehouseId: string; product: { id: string; kind: ItemKind; shelfLifeDays: number | null; name: string }; variantId: string | null; m: PostMovement; occurredAt: Date }) {
    const expiryAt = defaultExpiry(a.m.expiryAt, a.occurredAt, a.product.shelfLifeDays);
    if (!expiryAt) throw new BadRequestException(`Enter an expiry date for ${a.product.name}: it tracks lots and has no shelf life set`);
    const source: LotSource = a.m.lot?.source ?? ({ OPENING: 'OPENING', RECEIPT: 'RECEIPT', TRANSFER_IN: 'TRANSFER', ADJUSTMENT: 'ADJUSTMENT' } as Record<string, LotSource>)[a.m.movementType] ?? 'ADJUSTMENT';
    const no = (await this.numbers.issue(tx, tenantId, a.product.kind === ItemKind.MATERIAL ? 'LOT' : 'FINISHED_BATCH')).number;
    return tx.stockLot.create({
      data: {
        tenantId, no, productId: a.product.id, variantId: a.variantId, warehouseId: a.warehouseId, source,
        sourceRef: a.m.lot?.sourceRef ?? a.m.reference ?? null, supplierRef: a.m.lot?.supplierRef ?? null, supplierLot: a.m.lot?.supplierLot ?? null,
        receivedAt: a.occurredAt, expiryAt, quality: a.m.lot?.quality ?? 'RELEASED', parentId: a.m.lot?.parentId ?? null,
      },
    });
  }
}
