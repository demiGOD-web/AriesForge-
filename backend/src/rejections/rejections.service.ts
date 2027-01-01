import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { assignedPlaces } from '../sales/sales-context';
import type { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import type { RaiseRejectionDto } from './rejections.dto';

const WITH_NAMES = { warehouse: { select: { name: true } }, product: { select: { name: true } } };

@Injectable()
export class RejectionsService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService, private readonly ledger: StockLedgerService) {}

  places(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx: any) => {
      const mine = await assignedPlaces(tx, p);
      return tx.warehouse.findMany({ where: { tenantId: p.tenantId, isActive: true, ...(mine ? { id: { in: mine } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    });
  }

  list(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx: any) => {
      const mine = await assignedPlaces(tx, p);
      return tx.rejection.findMany({ where: { tenantId: p.tenantId, ...(mine ? { warehouseId: { in: mine } } : {}) }, include: WITH_NAMES, orderBy: { raisedAt: 'desc' }, take: 500 });
    });
  }

  private async allowPlace(tx: any, p: TenantPrincipal, warehouseId: string) {
    const mine = await assignedPlaces(tx, p);
    if (mine && !mine.includes(warehouseId)) throw new ForbiddenException('You are not assigned to this location');
  }

  /** Records the damaged goods. Stock and money do not move until someone approves. */
  raise(p: TenantPrincipal, dto: RaiseRejectionDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: any) => {
      await this.allowPlace(tx, p, dto.warehouseId);
      const [warehouse, product] = await Promise.all([
        tx.warehouse.findFirst({ where: { tenantId: p.tenantId, id: dto.warehouseId, isActive: true } }),
        tx.product.findFirst({ where: { tenantId: p.tenantId, id: dto.productId, isActive: true }, include: { variants: { where: { isActive: true } } } }),
      ]);
      if (!warehouse || !product) throw new NotFoundException('Location or item not found');
      const variant = product.variants.find((v: any) => v.id === dto.variantId);
      if (product.variants.length ? !variant : dto.variantId) throw new BadRequestException(product.variants.length ? 'Choose a size for this item' : 'This item has no sizes');
      const quantity = new Prisma.Decimal(dto.quantity);
      if (quantity.lte(0)) throw new BadRequestException('Quantity must be greater than zero');
      const unitCost = variant?.cost ?? product.costPrice ?? null;
      const { number } = await this.numbers.issue(tx, p.tenantId, 'REJECTION');
      return tx.rejection.create({ data: { tenantId: p.tenantId, no: number, warehouseId: warehouse.id, productId: product.id, variantId: variant?.id ?? null, quantity, reason: dto.reason, note: dto.note?.trim() || null, unitCost, value: unitCost === null ? null : quantity.mul(unitCost).toDecimalPlaces(6), raisedBy: p.userId } });
    }, { action: 'REJECTION_RAISED', entityType: 'Rejection', entityId: (r: any) => r.id, metadata: (r: any) => ({ no: r.no, reason: r.reason }) });
  }

  /** Approving writes the goods off stock; the ledger posting picks that issue up as a stock loss. */
  decide(p: TenantPrincipal, id: string, approve: boolean, note?: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: any) => {
      const r = await tx.rejection.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!r) throw new NotFoundException('Rejection not found');
      await this.allowPlace(tx, p, r.warehouseId);
      if (r.raisedBy === p.userId && p.role !== 'OWNER') throw new ForbiddenException('Someone else must review a rejection you raised');
      if (!approve && !note?.trim()) throw new BadRequestException('Say why this is declined');
      const status = approve ? 'APPROVED' : 'DECLINED';
      // Claim it first, so two reviewers cannot both write the stock off.
      const claimed = await tx.rejection.updateMany({ where: { tenantId: p.tenantId, id, status: 'PENDING' }, data: { status, decidedBy: p.userId, decidedAt: new Date(), decisionNote: note?.trim() || null } });
      if (!claimed.count) throw new BadRequestException('This rejection has already been reviewed');
      if (approve) await this.ledger.postMany(tx, p.tenantId, p.userId, { warehouseId: r.warehouseId, productId: r.productId, variantId: r.variantId, movementType: 'ISSUE', quantity: r.quantity, unitCost: r.unitCost, reference: r.no, notes: `Rejected: ${r.reason}` });
      return { id, no: r.no, status };
    }, { action: approve ? 'REJECTION_APPROVED' : 'REJECTION_DECLINED', entityType: 'Rejection', entityId: (x: any) => x.id, metadata: (x: any) => ({ no: x.no }) });
  }
}
