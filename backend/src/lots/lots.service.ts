import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { isExpired, isUsable, startOfUtcDay } from '../inventory/lot-math';
import { fromMicro } from '../sync/sync-count.parse';
import { ListLotsDto, SetQualityDto } from './dto/lots.dto';

const WHO = {
  product: { select: { id: true, sku: true, name: true, unit: true, kind: true } },
  variant: { select: { id: true, label: true } },
  warehouse: { select: { id: true, code: true, name: true } },
} as const;

@Injectable()
export class LotsService {
  constructor(private readonly db: TenantPrismaService, private readonly ledger: StockLedgerService) {}

  /** Lots with the quantity left in each. Quantities come from the ledger; nothing is stored on the lot. */
  list(tenantId: string, q: ListLotsDto = {}) {
    return this.db.run(tenantId, async (tx) => {
      const now = new Date();
      const today = startOfUtcDay(now);
      const where: Prisma.StockLotWhereInput = { tenantId, ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}), ...(q.productId ? { productId: q.productId } : {}), ...(q.supplierRef ? { supplierRef: q.supplierRef } : {}) };
      if (q.status === 'expired') where.expiryAt = { lt: today };
      else if (q.status === 'held') where.quality = { in: ['HOLD', 'REJECTED'] };
      else if (q.status === 'usable') { where.quality = 'RELEASED'; where.OR = [{ expiryAt: null }, { expiryAt: { gte: today } }]; }
      if (q.expiringInDays !== undefined) where.expiryAt = { gte: today, lte: new Date(today.getTime() + q.expiringInDays * 86_400_000) };
      const lots = await tx.stockLot.findMany({ where, include: WHO, orderBy: [{ expiryAt: 'asc' }, { receivedAt: 'asc' }, { no: 'asc' }], take: q.take ?? 200, skip: q.skip ?? 0 });
      const bal = await this.ledger.lotBalances(tx, tenantId, lots.map((l) => l.id));
      const rows = lots.map((l) => ({ ...l, quantity: fromMicro(bal.get(l.id) ?? 0n), expired: isExpired(l, now), usable: isUsable(l, now) }));
      return q.includeEmpty === 'true' ? rows : rows.filter((r) => bal.get(r.id) !== 0n && bal.get(r.id) !== undefined);
    });
  }

  /** One lot with its balance and every movement that touched it: where it came from and where it went. */
  async get(tenantId: string, id: string) {
    const r = await this.db.run(tenantId, async (tx) => {
      const lot = await tx.stockLot.findFirst({ where: { tenantId, id }, include: { ...WHO, parent: { select: { id: true, no: true, warehouseId: true } }, children: { select: { id: true, no: true, warehouseId: true } } } });
      if (!lot) return null;
      const movements = await tx.stockMovement.findMany({ where: { tenantId, lotId: id }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
      const bal = await this.ledger.lotBalances(tx, tenantId, [id]);
      const now = new Date();
      return { ...lot, quantity: fromMicro(bal.get(id) ?? 0n), expired: isExpired(lot, now), usable: isUsable(lot, now), movements };
    });
    if (!r) throw new NotFoundException('Lot not found');
    return r;
  }

  /** Hold, reject or release a lot. A rejected lot is final. Held and rejected lots are skipped by every issue and transfer. */
  setQuality(tenantId: string, userId: string, id: string, dto: SetQualityDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const lot = await tx.stockLot.findFirst({ where: { tenantId, id } });
      if (!lot) throw new NotFoundException('Lot not found');
      if (lot.quality === 'REJECTED') throw new BadRequestException('A rejected lot cannot be changed');
      if (dto.quality !== 'RELEASED' && !dto.note?.trim()) throw new BadRequestException('Say why the lot is being held or rejected');
      return tx.stockLot.update({ where: { id }, data: { quality: dto.quality, qualityNote: dto.note?.trim() ?? null } });
    }, { action: 'LOT_QUALITY_CHANGED', entityType: 'StockLot', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, quality: r.quality, productId: r.productId, warehouseId: r.warehouseId }) });
  }
}
