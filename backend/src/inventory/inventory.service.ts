import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { LocationType, Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentKey } from '../numbering/document-keys';
import { DocumentNumberService } from '../numbering/document-number.service';
import { StockLedgerService } from './stock-ledger.service';
import { CreateStockMovementDto } from './dto/create-stock-movement.dto';
import { CreateWarehouseDto, UpdateWarehouseDto } from './dto/create-warehouse.dto';

const OUT = ['ISSUE', 'TRANSFER_OUT'];
const clean = (a?: string[]) => (a ? [...new Set(a.map((s) => s.trim()).filter(Boolean))] : undefined);

@Injectable()
export class InventoryService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService, private readonly ledger: StockLedgerService) {}

  warehouses(tenantId: string, includeInactive = false) {
    return this.db.run(tenantId, (tx) => tx.warehouse.findMany({
      where: { tenantId, ...(includeInactive ? {} : { isActive: true }) },
      include: { branch: { select: { id: true, name: true, code: true, countryCode: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }));
  }

  async createWarehouse(tenantId: string, userId: string, dto: CreateWarehouseDto) {
    const type = dto.type ?? LocationType.WAREHOUSE;
    if (dto.isCentral && type !== LocationType.WAREHOUSE) throw new BadRequestException('Only a warehouse can be the central warehouse');
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const branch = dto.branchId
        ? await tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true } })
        : await tx.branch.findFirst({ where: { tenantId, isHeadOffice: true, isActive: true } });
      if (!branch) throw new NotFoundException(dto.branchId ? 'Branch not found' : 'No head office branch: choose a branch');
      const code = dto.code?.trim() || (await this.nextCode(tx, tenantId, type));
      try {
        const row = await tx.warehouse.create({ data: { tenantId, branchId: branch.id, code, name: dto.name.trim(), type, isCentral: !!dto.isCentral, zones: clean(dto.zones) ?? [], wings: clean(dto.wings) ?? [] } });
        if (row.isCentral) await tx.warehouse.updateMany({ where: { tenantId, isCentral: true, NOT: { id: row.id } }, data: { isCentral: false } });
        return row;
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('Warehouse code already exists');
        throw e;
      }
    }, { action: 'WAREHOUSE_CREATED', entityType: 'Warehouse', entityId: (r) => r.id, metadata: (r) => ({ code: r.code, type: r.type, branchId: r.branchId, isCentral: r.isCentral }) });
  }

  async updateWarehouse(tenantId: string, userId: string, id: string, dto: UpdateWarehouseDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const cur = await tx.warehouse.findFirst({ where: { tenantId, id } });
      if (!cur) throw new NotFoundException('Location not found');
      const type = dto.type ?? cur.type;
      const central = dto.isCentral ?? cur.isCentral;
      if (central && type !== LocationType.WAREHOUSE) throw new BadRequestException('Only a warehouse can be the central warehouse');
      if (central && dto.isActive === false) throw new BadRequestException('The central warehouse cannot be switched off. Choose another central warehouse first.');
      try {
        const row = await tx.warehouse.update({ where: { id }, data: { code: dto.code?.trim(), name: dto.name?.trim(), type: dto.type, isCentral: dto.isCentral, isActive: dto.isActive, zones: clean(dto.zones), wings: clean(dto.wings) } });
        if (dto.isCentral === true) await tx.warehouse.updateMany({ where: { tenantId, isCentral: true, NOT: { id } }, data: { isCentral: false } });
        return row;
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('Warehouse code already exists');
        throw e;
      }
    }, { action: 'WAREHOUSE_UPDATED', entityType: 'Warehouse', entityId: (r) => r.id, metadata: (r) => ({ code: r.code, type: r.type, isActive: r.isActive, changedFields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) }) });
  }

  async createMovement(tenantId: string, userId: string, dto: CreateStockMovementDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const rows = await this.ledger.postMany(tx, tenantId, userId, {
        warehouseId: dto.warehouseId, productId: dto.productId, variantId: dto.variantId ?? null, movementType: dto.movementType,
        quantity: new Prisma.Decimal(dto.quantity), unitCost: dto.unitCost === undefined ? null : new Prisma.Decimal(dto.unitCost),
        reference: dto.reference, notes: dto.notes, occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : undefined,
        lotId: dto.lotId, expiryAt: dto.expiryAt ? new Date(dto.expiryAt) : undefined, lot: dto.supplierLot ? { supplierLot: dto.supplierLot } : undefined,
      });
      // An issue from a lot-tracked item can span several lots: the first row is returned with the full split.
      return { ...rows[0], allocations: rows.map((r) => ({ id: r.id, lotId: r.lotId, quantity: r.quantity })) };
    }, { action: 'STOCK_MOVEMENT_CREATED', entityType: 'StockMovement', entityId: (r) => r.id, metadata: (r) => ({ movementType: r.movementType, quantity: r.quantity.toString(), warehouseId: r.warehouseId, productId: r.productId, variantId: r.variantId, occurredAt: r.occurredAt.toISOString() }) });
  }

  /** Stock on hand per place, item and size. Summed in the database, so it does not read every movement. */
  async stock(tenantId: string, warehouseId?: string) {
    return this.db.run(tenantId, async (tx) => {
      const groups = await tx.stockMovement.groupBy({ by: ['warehouseId', 'productId', 'variantId', 'movementType'], where: { tenantId, ...(warehouseId ? { warehouseId } : {}) }, _sum: { quantity: true } });
      const rows = new Map<string, { warehouseId: string; productId: string; variantId: string | null; quantity: Prisma.Decimal }>();
      for (const g of groups) {
        const key = `${g.warehouseId}:${g.productId}:${g.variantId ?? ''}`;
        const row = rows.get(key) ?? { warehouseId: g.warehouseId, productId: g.productId, variantId: g.variantId, quantity: new Prisma.Decimal(0) };
        const sum = g._sum.quantity ?? new Prisma.Decimal(0);
        row.quantity = row.quantity.add(OUT.includes(g.movementType) ? sum.negated() : sum);
        rows.set(key, row);
      }
      const ids = (f: 'warehouseId' | 'productId') => [...new Set([...rows.values()].map((r) => r[f]))];
      const vids = [...new Set([...rows.values()].map((r) => r.variantId).filter((v): v is string => !!v))];
      const [whs, prods, vars] = await Promise.all([
        tx.warehouse.findMany({ where: { tenantId, id: { in: ids('warehouseId') } }, select: { id: true, code: true, name: true, type: true } }),
        tx.product.findMany({ where: { tenantId, id: { in: ids('productId') } }, select: { id: true, sku: true, name: true, kind: true, unit: true } }),
        vids.length ? tx.productVariant.findMany({ where: { tenantId, id: { in: vids } }, select: { id: true, label: true } }) : Promise.resolve([]),
      ]);
      const W = new Map(whs.map((w) => [w.id, w])), P = new Map(prods.map((p) => [p.id, p])), V = new Map(vars.map((v) => [v.id, v]));
      return [...rows.values()]
        .map((r) => ({ tenantId, warehouse: W.get(r.warehouseId), product: P.get(r.productId), variant: r.variantId ? V.get(r.variantId) ?? null : null, quantity: r.quantity }))
        .sort((a, b) => String(a.warehouse?.code).localeCompare(String(b.warehouse?.code)) || String(a.product?.name).localeCompare(String(b.product?.name)) || String(a.variant?.label ?? '').localeCompare(String(b.variant?.label ?? '')));
    });
  }

  /** Codes come from the company's series for the type (BAK-01, OUT-01 ...). A code already taken is skipped. */
  private async nextCode(tx: Prisma.TransactionClient, tenantId: string, type: LocationType): Promise<string> {
    const key = `LOCATION_${type}` as DocumentKey;
    for (let i = 0; i < 50; i++) {
      const n = await this.numbers.issue(tx, tenantId, key);
      const taken = await tx.warehouse.findFirst({ where: { tenantId, code: n.number }, select: { id: true } });
      if (!taken) return n.number;
    }
    throw new ConflictException('No free location code found. Raise the next number of the series.');
  }

  private unique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002'; }
}
