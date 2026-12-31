import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CancelTransferDto, ListTransfersDto, ReceiveTransferDto, ResolveDiscrepancyDto, SendTransferDto } from './dto/transfers.dto';

type Tx = Prisma.TransactionClient;
const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));

const INCLUDE = {
  from: { select: { id: true, code: true, name: true } },
  to: { select: { id: true, code: true, name: true } },
  lines: {
    orderBy: { id: 'asc' as const },
    include: {
      product: { select: { id: true, sku: true, name: true, unit: true } },
      variant: { select: { id: true, label: true } },
      lots: { include: { lot: { select: { id: true, no: true, expiryAt: true } }, receivedLot: { select: { id: true, no: true } } }, orderBy: { id: 'asc' as const } },
    },
  },
} as const;

/**
 * Stock sent from one place to another. Sending takes the stock out of the sender straight away (so it cannot be sold
 * twice) and the transfer is "in transit" until the receiver books it in. Receiving puts what arrived into the receiver;
 * if less arrived, the difference stays visible as an open discrepancy until someone resolves it.
 * For lot-tracked items the same lots travel: each sent part becomes a new lot at the receiver with the same expiry date.
 */
@Injectable()
export class TransfersService {
  constructor(private readonly db: TenantPrismaService, private readonly ledger: StockLedgerService, private readonly numbers: DocumentNumberService) {}

  async send(tenantId: string, userId: string, dto: SendTransferDto) {
    if (dto.fromWarehouseId === dto.toWarehouseId) throw new BadRequestException('Choose two different places');
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const places = await tx.warehouse.findMany({ where: { tenantId, id: { in: [dto.fromWarehouseId, dto.toWarehouseId] }, isActive: true }, select: { id: true } });
      if (places.length !== 2) throw new NotFoundException('Sending or receiving place not found');
      // Fixed order so two transfers touching the same items cannot deadlock each other.
      const lines = [...dto.lines].sort((a, b) => `${a.productId}:${a.variantId ?? ''}:${a.lotId ?? ''}`.localeCompare(`${b.productId}:${b.variantId ?? ''}:${b.lotId ?? ''}`));
      const no = (await this.numbers.issue(tx, tenantId, 'STOCK_TRANSFER')).number;
      const sentAt = dto.sentAt ? new Date(dto.sentAt) : new Date();
      const t = await tx.stockTransfer.create({ data: { tenantId, no, fromWarehouseId: dto.fromWarehouseId, toWarehouseId: dto.toWarehouseId, sentBy: userId, sentAt, notes: dto.notes } });
      const costs = new Map((await tx.product.findMany({ where: { tenantId, id: { in: lines.map((l) => l.productId) } }, select: { id: true, costPrice: true } })).map((p) => [p.id, p.costPrice]));
      for (const l of lines) {
        const qty = micro(l.qty);
        if (qty <= 0n) throw new BadRequestException('Quantity must be greater than zero');
        const moves = await this.ledger.postMany(tx, tenantId, userId, {
          warehouseId: dto.fromWarehouseId, productId: l.productId, variantId: l.variantId ?? null, movementType: 'TRANSFER_OUT', quantity: D(qty),
          unitCost: costs.get(l.productId) ?? null, reference: no, notes: 'Transfer sent', occurredAt: sentAt, lotId: l.lotId,
        });
        const line = await tx.stockTransferLine.create({ data: { tenantId, transferId: t.id, productId: l.productId, variantId: l.variantId ?? null, qtySent: D(qty) } });
        const lotted = moves.filter((m) => m.lotId);
        if (lotted.length) await tx.stockTransferLot.createMany({ data: lotted.map((m) => ({ tenantId, lineId: line.id, lotId: m.lotId as string, qty: m.quantity })) });
      }
      return this.load(tx, tenantId, t.id);
    }, { action: 'STOCK_TRANSFER_SENT', entityType: 'StockTransfer', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, from: r.fromWarehouseId, to: r.toWarehouseId, lines: r.lines.length }) });
  }

  async receive(tenantId: string, userId: string, id: string, dto: ReceiveTransferDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const t = await this.mustBeInTransit(tx, tenantId, id);
      const asked = new Map<string, bigint>();
      for (const l of dto.lines ?? []) {
        if (asked.has(l.lineId)) throw new BadRequestException('A line is listed twice');
        asked.set(l.lineId, micro(l.qtyReceived));
      }
      for (const k of asked.keys()) if (!t.lines.some((l) => l.id === k)) throw new BadRequestException('A line does not belong to this transfer');
      const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
      let short = false;
      for (const line of [...t.lines].sort((a, b) => `${a.productId}:${a.variantId ?? ''}`.localeCompare(`${b.productId}:${b.variantId ?? ''}`))) {
        const sent = micro(line.qtySent);
        const got = asked.has(line.id) ? (asked.get(line.id) as bigint) : sent;
        if (got > sent) throw new BadRequestException('More arrived than was sent. Receive what was sent, then record the extra as its own movement.');
        if (got < sent) short = true;
        const unitCost = (await tx.product.findFirst({ where: { tenantId, id: line.productId }, select: { costPrice: true } }))?.costPrice ?? null;
        if (line.lots.length) {
          let left = got;
          // Earliest-expiring lots arrive first; a shortage falls on the latest-expiring.
          for (const part of [...line.lots].sort((a, b) => (a.lot.expiryAt?.getTime() ?? Infinity) - (b.lot.expiryAt?.getTime() ?? Infinity) || a.id.localeCompare(b.id))) {
            const q = micro(part.qty);
            const take = left < q ? left : q;
            left -= take;
            if (take > 0n) {
              const src = await tx.stockLot.findFirstOrThrow({ where: { tenantId, id: part.lotId } });
              const [m] = await this.ledger.postMany(tx, tenantId, userId, {
                warehouseId: t.toWarehouseId, productId: line.productId, variantId: line.variantId, movementType: 'TRANSFER_IN', quantity: D(take), unitCost,
                reference: t.no, notes: 'Transfer received', occurredAt: receivedAt, expiryAt: src.expiryAt,
                lot: { source: 'TRANSFER', sourceRef: t.no, parentId: src.id, supplierRef: src.supplierRef, supplierLot: src.supplierLot, quality: 'RELEASED' },
              });
              await tx.stockTransferLot.update({ where: { id: part.id }, data: { receivedLotId: m.lotId, qtyReceived: D(take) } });
            } else {
              await tx.stockTransferLot.update({ where: { id: part.id }, data: { qtyReceived: D(0n) } });
            }
          }
        } else if (got > 0n) {
          await this.ledger.postMany(tx, tenantId, userId, { warehouseId: t.toWarehouseId, productId: line.productId, variantId: line.variantId, movementType: 'TRANSFER_IN', quantity: D(got), unitCost, reference: t.no, notes: 'Transfer received', occurredAt: receivedAt });
        }
        await tx.stockTransferLine.update({ where: { id: line.id }, data: { qtyReceived: D(got) } });
      }
      if (short && !dto.discrepancyNote?.trim()) throw new BadRequestException('Something arrived short: say what happened in the discrepancy note');
      await tx.stockTransfer.update({
        where: { id },
        data: { status: 'RECEIVED', receivedBy: userId, receivedAt, ...(short ? { discrepancy: 'OPEN', discrepancyNote: dto.discrepancyNote?.trim() } : {}) },
      });
      return this.load(tx, tenantId, id);
    }, { action: 'STOCK_TRANSFER_RECEIVED', entityType: 'StockTransfer', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, discrepancy: r.discrepancy }) });
  }

  /** Called off before it arrived: everything goes back into the sender's own lots. */
  async cancel(tenantId: string, userId: string, id: string, dto: CancelTransferDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const t = await this.mustBeInTransit(tx, tenantId, id);
      const now = new Date();
      for (const line of [...t.lines].sort((a, b) => `${a.productId}:${a.variantId ?? ''}`.localeCompare(`${b.productId}:${b.variantId ?? ''}`))) {
        await this.giveBack(tx, tenantId, userId, t, line, 'full', now, 'Transfer cancelled');
      }
      await tx.stockTransfer.update({ where: { id }, data: { status: 'CANCELLED', cancelledBy: userId, cancelledAt: now, ...(dto.reason ? { notes: [t.notes, `Cancelled: ${dto.reason.trim()}`].filter(Boolean).join('\n') } : {}) } });
      return this.load(tx, tenantId, id);
    }, { action: 'STOCK_TRANSFER_CANCELLED', entityType: 'StockTransfer', entityId: (r) => r.id, metadata: (r) => ({ no: r.no }) });
  }

  /** Settles a short receipt: accept the loss, or return the missing stock to the sender once it is found. */
  async resolve(tenantId: string, userId: string, id: string, dto: ResolveDiscrepancyDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const t = await tx.stockTransfer.findFirst({ where: { tenantId, id }, include: INCLUDE });
      if (!t) throw new NotFoundException('Transfer not found');
      if (t.status !== 'RECEIVED' || t.discrepancy !== 'OPEN') throw new ConflictException('This transfer has no open discrepancy');
      const now = new Date();
      if (dto.resolution === 'RETURNED') {
        for (const line of [...t.lines].sort((a, b) => `${a.productId}:${a.variantId ?? ''}`.localeCompare(`${b.productId}:${b.variantId ?? ''}`))) {
          await this.giveBack(tx, tenantId, userId, t, line, 'missing', now, 'Missing transfer stock returned');
        }
      }
      await tx.stockTransfer.update({ where: { id }, data: { discrepancy: 'RESOLVED', resolution: dto.resolution, resolvedBy: userId, resolvedAt: now, resolutionNote: dto.note.trim() } });
      return this.load(tx, tenantId, id);
    }, { action: 'STOCK_TRANSFER_DISCREPANCY_RESOLVED', entityType: 'StockTransfer', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, resolution: r.resolution }) });
  }

  list(tenantId: string, q: ListTransfersDto = {}) {
    return this.db.run(tenantId, (tx) => tx.stockTransfer.findMany({
      where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.discrepancy === 'open' ? { discrepancy: 'OPEN' as const } : {}), ...(q.fromWarehouseId ? { fromWarehouseId: q.fromWarehouseId } : {}), ...(q.toWarehouseId ? { toWarehouseId: q.toWarehouseId } : {}) },
      include: { from: INCLUDE.from, to: INCLUDE.to }, orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
    }));
  }

  async get(tenantId: string, id: string) {
    const r = await this.db.run(tenantId, (tx) => tx.stockTransfer.findFirst({ where: { tenantId, id }, include: INCLUDE }));
    if (!r) throw new NotFoundException('Transfer not found');
    return r;
  }

  private async load(tx: Tx, tenantId: string, id: string) {
    return tx.stockTransfer.findFirstOrThrow({ where: { tenantId, id }, include: INCLUDE });
  }

  private async mustBeInTransit(tx: Tx, tenantId: string, id: string) {
    // The lock makes two people receiving (or receiving and cancelling) the same transfer take turns.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:transfer:${id}`}))`;
    const t = await tx.stockTransfer.findFirst({ where: { tenantId, id }, include: INCLUDE });
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status !== 'IN_TRANSIT') throw new ConflictException('This transfer is no longer in transit');
    return t;
  }

  /** Puts stock back at the sender: into its original lots, or as a plain receipt for items without lots. */
  private async giveBack(tx: Tx, tenantId: string, userId: string, t: { id: string; no: string; fromWarehouseId: string }, line: { productId: string; variantId: string | null; qtySent: Prisma.Decimal; qtyReceived: Prisma.Decimal | null; lots: Array<{ lotId: string; qty: Prisma.Decimal; qtyReceived: Prisma.Decimal | null }> }, which: 'full' | 'missing', at: Date, notes: string) {
    const unitCost = (await tx.product.findFirst({ where: { tenantId, id: line.productId }, select: { costPrice: true } }))?.costPrice ?? null;
    const base = { warehouseId: t.fromWarehouseId, productId: line.productId, variantId: line.variantId, movementType: 'TRANSFER_IN' as const, unitCost, reference: t.no, notes, occurredAt: at };
    if (line.lots.length) {
      for (const part of line.lots) {
        const back = micro(part.qty) - (which === 'missing' ? micro(part.qtyReceived ?? new Prisma.Decimal(0)) : 0n);
        if (back > 0n) await this.ledger.postMany(tx, tenantId, userId, { ...base, quantity: D(back), lotId: part.lotId });
      }
    } else {
      const back = micro(line.qtySent) - (which === 'missing' ? micro(line.qtyReceived ?? new Prisma.Decimal(0)) : 0n);
      if (back > 0n) await this.ledger.postMany(tx, tenantId, userId, { ...base, quantity: D(back) });
    }
  }
}
