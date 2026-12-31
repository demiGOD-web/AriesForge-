import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ItemKind, Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateVariantDto, UpdateVariantDto } from './dto/create-variant.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { UpdateProductDto } from './dto/update-product.dto';

const dec = (n: number | undefined) => (n === undefined ? undefined : new Prisma.Decimal(n));
const decOrNull = (n: number | undefined) => (n === undefined ? null : new Prisma.Decimal(n));

@Injectable()
export class ProductsService {
  constructor(private readonly tenantDb: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  list(tenantId: string, q: ListProductsDto = {}) {
    const includeInactive = q.includeInactive === 'true';
    return this.tenantDb.run(tenantId, (tx) => tx.product.findMany({
      where: { tenantId, ...(includeInactive ? {} : { isActive: true }), ...(q.kind ? { kind: q.kind } : {}) },
      include: { variants: { where: includeInactive ? {} : { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }], take: q.take ?? 500, skip: q.skip ?? 0,
    }));
  }

  async get(tenantId: string, id: string) {
    const row = await this.tenantDb.run(tenantId, (tx) => tx.product.findFirst({ where: { tenantId, id }, include: { variants: { orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] } } }));
    if (!row) throw new NotFoundException('Item not found');
    return row;
  }

  async create(tenantId: string, userId: string, dto: CreateProductDto) {
    const kind = dto.kind ?? ItemKind.PRODUCT;
    if (dto.variants?.length && kind !== ItemKind.PRODUCT) throw new BadRequestException('Only finished products can have sizes');
    const labels = (dto.variants ?? []).map((v) => v.label.trim().toLowerCase());
    if (new Set(labels).size !== labels.length) throw new BadRequestException('Two sizes have the same name');
    return this.tenantDb.runAudited(tenantId, userId, async (tx) => {
      const sku = dto.sku?.trim() || (await this.nextCode(tx, tenantId, kind));
      if (dto.barcode) await this.assertBarcodeFree(tx, tenantId, dto.barcode);
      for (const v of dto.variants ?? []) if (v.barcode) await this.assertBarcodeFree(tx, tenantId, v.barcode);
      try {
        const row = await tx.product.create({
          data: {
            tenantId, sku, name: dto.name.trim(), description: dto.description, kind,
            unit: dto.unit?.trim() || 'each', category: dto.category?.trim(), wing: dto.wing?.trim(), barcode: dto.barcode?.trim(),
            shelfLifeDays: dto.shelfLifeDays, tracksLots: dto.tracksLots ?? false, minLevel: dec(dto.minLevel), reorderQty: dec(dto.reorderQty),
            unitPrice: new Prisma.Decimal(dto.unitPrice ?? 0), costPrice: decOrNull(dto.costPrice), salesTaxCode: dto.salesTaxCode?.trim(),
          },
        });
        if (dto.variants?.length) {
          await tx.productVariant.createMany({ data: dto.variants.map((v, i) => ({ tenantId, productId: row.id, label: v.label.trim(), barcode: v.barcode?.trim(), price: dec(v.price), cost: dec(v.cost), sortOrder: v.sortOrder ?? i })) });
        }
        const variants = await tx.productVariant.findMany({ where: { tenantId, productId: row.id }, orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
        return { ...row, variants };
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('An item with this code or barcode already exists');
        throw e;
      }
    }, { action: 'PRODUCT_CREATED', entityType: 'Product', entityId: (r) => r.id, metadata: (r) => ({ sku: r.sku, kind: r.kind, unitPrice: r.unitPrice.toString(), variants: r.variants.length }) });
  }

  async update(tenantId: string, userId: string, id: string, dto: UpdateProductDto) {
    return this.tenantDb.runAudited(tenantId, userId, async (tx) => {
      const row = await tx.product.findFirst({ where: { tenantId, id }, select: { id: true, tracksLots: true } });
      if (!row) throw new NotFoundException('Item not found');
      if (dto.barcode) await this.assertBarcodeFree(tx, tenantId, dto.barcode, id);
      if (dto.tracksLots !== undefined && dto.tracksLots !== row.tracksLots && (await tx.stockMovement.count({ where: { tenantId, productId: id } })) > 0) {
        throw new BadRequestException('Lot tracking cannot be switched once the item has stock history');
      }
      try {
        return await tx.product.update({
          where: { id },
          data: {
            sku: dto.sku?.trim(), name: dto.name?.trim(), description: dto.description, unit: dto.unit?.trim(), category: dto.category?.trim(),
            wing: dto.wing?.trim(), barcode: dto.barcode === undefined ? undefined : dto.barcode.trim() || null, shelfLifeDays: dto.shelfLifeDays, tracksLots: dto.tracksLots, minLevel: dec(dto.minLevel), reorderQty: dec(dto.reorderQty),
            unitPrice: dec(dto.unitPrice), costPrice: dec(dto.costPrice), salesTaxCode: dto.salesTaxCode?.trim(), isActive: dto.isActive,
          },
        });
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('An item with this code or barcode already exists');
        throw e;
      }
    }, { action: 'PRODUCT_UPDATED', entityType: 'Product', entityId: (r) => r.id, metadata: () => ({ changedFields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) }) });
  }

  async addVariant(tenantId: string, userId: string, productId: string, dto: CreateVariantDto) {
    return this.tenantDb.runAudited(tenantId, userId, async (tx) => {
      const p = await tx.product.findFirst({ where: { tenantId, id: productId }, select: { id: true, kind: true } });
      if (!p) throw new NotFoundException('Item not found');
      if (p.kind !== ItemKind.PRODUCT) throw new BadRequestException('Only finished products can have sizes');
      if (dto.barcode) await this.assertBarcodeFree(tx, tenantId, dto.barcode);
      try {
        return await tx.productVariant.create({ data: { tenantId, productId, label: dto.label.trim(), barcode: dto.barcode?.trim(), price: dec(dto.price), cost: dec(dto.cost), sortOrder: dto.sortOrder ?? 0 } });
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('This item already has a size with that name or barcode');
        throw e;
      }
    }, { action: 'PRODUCT_VARIANT_CREATED', entityType: 'ProductVariant', entityId: (r) => r.id, metadata: (r) => ({ productId: r.productId }) });
  }

  async updateVariant(tenantId: string, userId: string, productId: string, variantId: string, dto: UpdateVariantDto) {
    return this.tenantDb.runAudited(tenantId, userId, async (tx) => {
      const v = await tx.productVariant.findFirst({ where: { tenantId, productId, id: variantId }, select: { id: true } });
      if (!v) throw new NotFoundException('Size not found');
      if (dto.barcode) await this.assertBarcodeFree(tx, tenantId, dto.barcode, undefined, variantId);
      try {
        return await tx.productVariant.update({ where: { id: variantId }, data: { label: dto.label?.trim(), barcode: dto.barcode?.trim(), price: dec(dto.price), cost: dec(dto.cost), sortOrder: dto.sortOrder, isActive: dto.isActive } });
      } catch (e) {
        if (this.unique(e)) throw new ConflictException('This item already has a size with that name or barcode');
        throw e;
      }
    }, { action: 'PRODUCT_VARIANT_UPDATED', entityType: 'ProductVariant', entityId: (r) => r.id, metadata: (r) => ({ productId: r.productId, changedFields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) }) });
  }

  /**
   * Issues item codes from the company's series. An imported item may already hold a code the series would produce next,
   * so a taken code is skipped (that number is then used up, which is the only way a gap can appear here).
   */
  private async nextCode(tx: Prisma.TransactionClient, tenantId: string, kind: ItemKind): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const n = await this.numbers.issue(tx, tenantId, kind === ItemKind.MATERIAL ? 'MATERIAL' : 'PRODUCT');
      const taken = await tx.product.findFirst({ where: { tenantId, sku: n.number }, select: { id: true } });
      if (!taken) return n.number;
    }
    throw new ConflictException('No free item code found. Raise the next number of the series.');
  }

  /** A barcode must identify exactly one thing, so item and size barcodes share one namespace. */
  private async assertBarcodeFree(tx: Prisma.TransactionClient, tenantId: string, barcode: string, exceptProductId?: string, exceptVariantId?: string) {
    const b = barcode.trim();
    const [p, v] = await Promise.all([
      tx.product.findFirst({ where: { tenantId, barcode: b, ...(exceptProductId ? { NOT: { id: exceptProductId } } : {}) }, select: { id: true } }),
      tx.productVariant.findFirst({ where: { tenantId, barcode: b, ...(exceptVariantId ? { NOT: { id: exceptVariantId } } : {}) }, select: { id: true } }),
    ]);
    if (p || v) throw new ConflictException('This barcode is already used by another item or size');
  }

  private unique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002'; }
}
