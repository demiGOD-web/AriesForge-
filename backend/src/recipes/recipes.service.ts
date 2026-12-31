import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ItemKind, Prisma, RecipeKind } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreateRecipeDto, ListRecipesDto, RecipeLineDto, ReplaceLinesDto, UpdateRecipeDto } from './dto/recipe.dto';
import { MicroRecipe, costOf, flatten, mulDiv } from './recipe-math';

const D = (n: number | string | bigint) => new Prisma.Decimal(typeof n === 'bigint' ? fromMicro(n) : String(n));

@Injectable()
export class RecipesService {
  constructor(private readonly db: TenantPrismaService) {}

  list(tenantId: string, q: ListRecipesDto = {}) {
    return this.db.run(tenantId, (tx) => tx.recipe.findMany({
      where: { tenantId, ...(q.includeInactive === 'true' ? {} : { isActive: true }), ...(q.kind ? { kind: q.kind } : {}), ...(q.productId ? { productId: q.productId } : {}) },
      include: { product: { select: { id: true, sku: true, name: true } }, variant: { select: { id: true, label: true } }, _count: { select: { lines: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1000,
    }));
  }

  /** One recipe with its lines, the materials it needs for one batch (sub-recipes broken down) and what a batch costs. */
  async get(tenantId: string, id: string) {
    return this.db.run(tenantId, async (tx) => {
      const r = await tx.recipe.findFirst({
        where: { tenantId, id },
        include: {
          product: { select: { id: true, sku: true, name: true } }, variant: { select: { id: true, label: true } },
          lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { material: { select: { id: true, sku: true, name: true, unit: true } }, component: { select: { id: true, name: true, unit: true } } } },
        },
      });
      if (!r) throw new NotFoundException('Recipe not found');
      const graph = await this.loadGraph(tx, tenantId, [id]);
      let perBatch: Array<{ materialId: string; sku: string; name: string; unit: string; qty: string; unitCost: string | null }> = [];
      let materialCost = 0n; let missing: string[] = [];
      try {
        const need = flatten(graph, id, micro(r.batchQty));
        const items = await tx.product.findMany({ where: { tenantId, id: { in: [...need.keys()] } }, select: { id: true, sku: true, name: true, unit: true, costPrice: true } });
        const costs = new Map(items.map((i) => [i.id, i.costPrice === null ? null : micro(i.costPrice)] as [string, bigint | null]));
        const c = costOf(need, costs); materialCost = c.total; missing = c.missing;
        perBatch = items.map((i) => ({ materialId: i.id, sku: i.sku, name: i.name, unit: i.unit, qty: fromMicro(need.get(i.id) ?? 0n), unitCost: i.costPrice === null ? null : i.costPrice.toString() }));
      } catch { /* a broken chain is reported by the empty list; editing the lines fixes it */ }
      const other = micro(r.otherCost); const total = materialCost + other;
      return { ...r, perBatch, cost: { materialCost: fromMicro(materialCost), otherCost: fromMicro(other), totalCost: fromMicro(total), unitCost: fromMicro(mulDiv(total, 1_000_000n, micro(r.batchQty))), materialsWithoutCost: missing } };
    });
  }

  async create(tenantId: string, userId: string, dto: CreateRecipeDto) {
    const kind = dto.kind ?? RecipeKind.PRODUCT;
    if (kind === RecipeKind.PRODUCT && !dto.productId) throw new BadRequestException('Choose the product this recipe is for');
    if (kind === RecipeKind.SUB_RECIPE && (!dto.name || !dto.unit)) throw new BadRequestException('A sub-recipe needs a name and a unit');
    if (kind === RecipeKind.SUB_RECIPE && (dto.productId || dto.variantId)) throw new BadRequestException('A sub-recipe does not belong to a product');
    return this.db.runAudited(tenantId, userId, async (tx) => {
      if (kind === RecipeKind.PRODUCT) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`recipe:${tenantId}:${dto.productId}:${dto.variantId ?? ''}`}))`;
        const p = await tx.product.findFirst({ where: { tenantId, id: dto.productId, isActive: true }, select: { id: true, kind: true } });
        if (!p) throw new NotFoundException('Product not found');
        if (p.kind !== ItemKind.PRODUCT) throw new BadRequestException('Only a finished product has a recipe');
        if (dto.variantId) {
          const v = await tx.productVariant.findFirst({ where: { tenantId, id: dto.variantId, productId: p.id, isActive: true }, select: { id: true } });
          if (!v) throw new BadRequestException('That size does not belong to this product');
        }
        await this.assertNoActiveTwin(tx, tenantId, p.id, dto.variantId ?? null);
      }
      const lines = await this.checkLines(tx, tenantId, dto.lines);
      const row = await tx.recipe.create({ data: { tenantId, kind, productId: dto.productId, variantId: dto.variantId, name: dto.name?.trim(), unit: dto.unit?.trim(), batchQty: D(dto.batchQty), otherCost: D(dto.otherCost ?? 0), notes: dto.notes } });
      await tx.recipeLine.createMany({ data: lines.map((l, i) => ({ tenantId, recipeId: row.id, materialId: l.materialId ?? null, componentId: l.componentId ?? null, qty: D(l.qty), sortOrder: i })) });
      return row;
    }, { action: 'RECIPE_CREATED', entityType: 'Recipe', entityId: (r) => r.id, metadata: (r) => ({ kind: r.kind, productId: r.productId, variantId: r.variantId, lines: dto.lines.length }) });
  }

  async update(tenantId: string, userId: string, id: string, dto: UpdateRecipeDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const cur = await tx.recipe.findFirst({ where: { tenantId, id } });
      if (!cur) throw new NotFoundException('Recipe not found');
      if (cur.kind === RecipeKind.PRODUCT && (dto.name !== undefined || dto.unit !== undefined)) throw new BadRequestException('Only a sub-recipe has its own name and unit');
      if (dto.isActive === true && !cur.isActive && cur.kind === RecipeKind.PRODUCT && cur.productId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`recipe:${tenantId}:${cur.productId}:${cur.variantId ?? ''}`}))`;
        await this.assertNoActiveTwin(tx, tenantId, cur.productId, cur.variantId, id);
      }
      if (dto.isActive === false && cur.kind === RecipeKind.SUB_RECIPE) {
        const users = await tx.recipeLine.count({ where: { tenantId, componentId: id, recipe: { isActive: true } } });
        if (users > 0) throw new ConflictException(`This sub-recipe is used by ${users} active recipe line(s). Remove it from them first.`);
      }
      return tx.recipe.update({ where: { id }, data: { name: dto.name?.trim(), unit: dto.unit?.trim(), batchQty: dto.batchQty === undefined ? undefined : D(dto.batchQty), otherCost: dto.otherCost === undefined ? undefined : D(dto.otherCost), notes: dto.notes, isActive: dto.isActive } });
    }, { action: 'RECIPE_UPDATED', entityType: 'Recipe', entityId: (r) => r.id, metadata: () => ({ changedFields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) }) });
  }

  /** Replaces all lines. Past production runs keep their own copy of what was used, so they are not affected. */
  async replaceLines(tenantId: string, userId: string, id: string, dto: ReplaceLinesDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const cur = await tx.recipe.findFirst({ where: { tenantId, id } });
      if (!cur) throw new NotFoundException('Recipe not found');
      const lines = await this.checkLines(tx, tenantId, dto.lines);
      // A loop through sub-recipes (A uses B uses A) is refused before anything is written.
      const graph = await this.loadGraph(tx, tenantId, lines.map((l) => l.componentId).filter((x): x is string => !!x));
      graph.set(id, { id, batchQty: micro(cur.batchQty), lines: lines.map((l) => ({ materialId: l.materialId ?? null, componentId: l.componentId ?? null, qty: micro(l.qty) })) });
      try { flatten(graph, id, micro(cur.batchQty)); } catch (e) { throw new BadRequestException((e as Error).message); }
      await tx.recipeLine.deleteMany({ where: { tenantId, recipeId: id } });
      await tx.recipeLine.createMany({ data: lines.map((l, i) => ({ tenantId, recipeId: id, materialId: l.materialId ?? null, componentId: l.componentId ?? null, qty: D(l.qty), sortOrder: i })) });
      return tx.recipe.update({ where: { id }, data: { updatedAt: new Date() } });
    }, { action: 'RECIPE_LINES_REPLACED', entityType: 'Recipe', entityId: (r) => r.id, metadata: () => ({ lines: dto.lines.length }) });
  }

  /** Loads the recipes reachable from the given ids through sub-recipe lines (bounded). */
  async loadGraph(tx: Prisma.TransactionClient, tenantId: string, startIds: string[]): Promise<Map<string, MicroRecipe>> {
    const graph = new Map<string, MicroRecipe>();
    let frontier = [...new Set(startIds)];
    for (let round = 0; frontier.length && round < 8; round++) {
      const rows = await tx.recipe.findMany({ where: { tenantId, id: { in: frontier } }, include: { lines: true } });
      frontier = [];
      for (const r of rows) {
        graph.set(r.id, { id: r.id, batchQty: micro(r.batchQty), lines: r.lines.map((l) => ({ materialId: l.materialId, componentId: l.componentId, qty: micro(l.qty) })) });
        for (const l of r.lines) if (l.componentId && !graph.has(l.componentId)) frontier.push(l.componentId);
      }
      frontier = [...new Set(frontier)];
    }
    return graph;
  }

  /** Validates lines, merges repeats of the same material or sub-recipe, and checks they exist and are the right kind. */
  private async checkLines(tx: Prisma.TransactionClient, tenantId: string, input: RecipeLineDto[]) {
    const merged = new Map<string, RecipeLineDto>();
    for (const l of input) {
      if (!!l.materialId === !!l.componentId) throw new BadRequestException('Each line is either a raw material or a sub-recipe');
      const key = l.materialId ? 'm:' + l.materialId : 'c:' + l.componentId;
      const prev = merged.get(key);
      merged.set(key, prev ? { ...prev, qty: Number((prev.qty + l.qty).toFixed(6)) } : { ...l });
    }
    const lines = [...merged.values()];
    const mids = lines.map((l) => l.materialId).filter((x): x is string => !!x);
    const cids = lines.map((l) => l.componentId).filter((x): x is string => !!x);
    if (mids.length) {
      const found = await tx.product.findMany({ where: { tenantId, id: { in: mids }, kind: ItemKind.MATERIAL, isActive: true }, select: { id: true } });
      if (found.length !== mids.length) throw new BadRequestException('A line uses an item that is not an active raw material');
    }
    if (cids.length) {
      const found = await tx.recipe.findMany({ where: { tenantId, id: { in: cids }, kind: RecipeKind.SUB_RECIPE, isActive: true }, select: { id: true } });
      if (found.length !== cids.length) throw new BadRequestException('A line uses a sub-recipe that does not exist or is switched off');
    }
    return lines;
  }

  private async assertNoActiveTwin(tx: Prisma.TransactionClient, tenantId: string, productId: string, variantId: string | null, exceptId?: string) {
    const twin = await tx.recipe.findFirst({ where: { tenantId, kind: RecipeKind.PRODUCT, productId, variantId, isActive: true, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { id: true } });
    if (twin) throw new ConflictException(variantId ? 'This size already has an active recipe. Switch it off first.' : 'This product already has an active base recipe. Switch it off first.');
  }
}
