import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ItemKind, Prisma, RecipeKind } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { MicroRecipe, costOf, flatten, mulDiv, pickRecipe } from '../recipes/recipe-math';
import { RecipesService } from '../recipes/recipes.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreateRunDto, ListRunsDto, SuggestDto } from './dto/production.dto';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
type Tx = Prisma.TransactionClient;

type Plan = {
  recipeId: string | null; batchQty: bigint; otherPerBatch: bigint;
};

@Injectable()
export class ProductionService {
  constructor(
    private readonly db: TenantPrismaService,
    private readonly recipes: RecipesService,
    private readonly ledger: StockLedgerService,
    private readonly numbers: DocumentNumberService,
  ) {}

  /** "Suggest from recipe": the materials and cost for making `qty` of a product (or size). */
  suggest(tenantId: string, q: SuggestDto) {
    return this.db.run(tenantId, async (tx) => {
      const { product, variantId } = await this.productAndSize(tx, tenantId, q.productId, q.variantId ?? null);
      const plan = await this.plan(tx, tenantId, product.id, variantId);
      if (!plan) throw new NotFoundException('No recipe on file for this product' + (variantId ? ' and size' : '') + '. Enter the materials by hand.');
      const out = q.qty !== undefined ? micro(q.qty) : plan.batchQty;
      return this.describe(tx, tenantId, plan, out);
    });
  }

  /**
   * Records a finished production run: uses up the materials and receives the product in the same transaction,
   * so either everything is posted or nothing is. Cost is at the items' standard cost (their cost price).
   */
  async createRun(tenantId: string, userId: string, dto: CreateRunDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const { product, variantId } = await this.productAndSize(tx, tenantId, dto.productId, dto.variantId ?? null);
      const out = micro(dto.qtyOut);
      if (out <= 0n) throw new BadRequestException('Quantity made must be above zero');
      const plan = await this.plan(tx, tenantId, product.id, variantId);
      const rejected = micro(dto.rejectedQty ?? 0);
      const made = out + rejected;
      const planned = plan ? flatten(await this.planGraph(tx, tenantId, plan), 'root', made) : new Map<string, bigint>();

      // What was used: the lines sent, else the recipe scaled to the quantity.
      const actual = new Map<string, bigint>();
      if (dto.lines) for (const l of dto.lines) actual.set(l.materialId, (actual.get(l.materialId) ?? 0n) + micro(l.qty));
      else if (plan) for (const [id, q] of planned) actual.set(id, q);
      else throw new BadRequestException('No recipe on file for this product. Enter the materials that were used.');
      for (const [id, q] of [...actual]) if (q <= 0n) actual.delete(id);
      if (actual.size === 0) throw new BadRequestException('No materials were used');

      const ids = [...new Set([...actual.keys(), ...planned.keys()])];
      const items = await tx.product.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true, kind: true, isActive: true, costPrice: true } });
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const id of actual.keys()) {
        const it = byId.get(id);
        if (!it || it.kind !== ItemKind.MATERIAL || !it.isActive) throw new BadRequestException('A line uses an item that is not an active raw material');
      }
      const costs = new Map(items.map((i) => [i.id, i.costPrice === null ? null : micro(i.costPrice)] as [string, bigint | null]));
      const { total: materialCost, missing } = costOf(actual, costs);
      const other = plan ? mulDiv(plan.otherPerBatch, made, plan.batchQty) : 0n;
      const totalCost = materialCost + other;
      const unitCost = mulDiv(totalCost, 1_000_000n, out);

      if (dto.planId) {
        // Locks the plan row, so it cannot be completed or cancelled while this run is being posted.
        const open = await tx.productionPlan.updateMany({
          where: { tenantId, id: dto.planId, warehouseId: dto.warehouseId, productId: product.id, variantId, status: { in: ['PLANNED', 'IN_PROGRESS'] } },
          data: { status: 'IN_PROGRESS' },
        });
        if (open.count !== 1) throw new BadRequestException('That plan is not open for this product, size and location');
      }

      const no = (await this.numbers.issue(tx, tenantId, 'PRODUCTION_RUN')).number;
      const producedAt = dto.producedAt ? new Date(dto.producedAt) : new Date();

      // Materials first, in a fixed order, so two runs using the same materials cannot deadlock each other.
      for (const id of [...actual.keys()].sort()) {
        await this.ledger.postMany(tx, tenantId, userId, { warehouseId: dto.warehouseId, productId: id, movementType: 'ISSUE', quantity: D(actual.get(id) as bigint), unitCost: costs.get(id) == null ? null : D(costs.get(id) as bigint), reference: no, notes: 'Production consumption', occurredAt: producedAt });
      }
      await this.ledger.postMany(tx, tenantId, userId, { warehouseId: dto.warehouseId, productId: product.id, variantId, movementType: 'RECEIPT', quantity: D(out), unitCost: D(unitCost), reference: no, notes: 'Production output', occurredAt: producedAt, lot: { source: 'PRODUCTION', sourceRef: no } });

      const run = await tx.productionRun.create({
        data: { tenantId, no, warehouseId: dto.warehouseId, productId: product.id, variantId, recipeId: plan?.recipeId ?? null, planId: dto.planId ?? null, qtyOut: D(out), rejectedQty: D(rejected), plannedQty: dto.plannedQty === undefined ? null : D(micro(dto.plannedQty)), materialCost: D(materialCost), otherCost: D(other), totalCost: D(totalCost), unitCost: D(unitCost), notes: dto.notes, producedAt, createdBy: userId },
      });
      await tx.productionRunLine.createMany({
        data: [...actual.keys()].sort().map((id) => ({ tenantId, runId: run.id, materialId: id, plannedQty: D(planned.get(id) ?? 0n), actualQty: D(actual.get(id) as bigint), unitCost: D(costs.get(id) ?? 0n) })),
      });
      return { ...run, materialsWithoutCost: missing };
    }, { action: 'PRODUCTION_RUN_POSTED', entityType: 'ProductionRun', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, productId: r.productId, variantId: r.variantId, qtyOut: r.qtyOut.toString(), totalCost: r.totalCost.toString(), warehouseId: r.warehouseId }) });
  }

  list(tenantId: string, q: ListRunsDto = {}) {
    return this.db.run(tenantId, (tx) => tx.productionRun.findMany({
      where: { tenantId, ...(q.productId ? { productId: q.productId } : {}), ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}) },
      include: { product: { select: { id: true, sku: true, name: true } }, variant: { select: { id: true, label: true } }, warehouse: { select: { id: true, code: true, name: true } }, lines: { include: { material: { select: { name: true, unit: true } } } } },
      orderBy: [{ producedAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
    }));
  }

  async get(tenantId: string, id: string) {
    const r = await this.db.run(tenantId, (tx) => tx.productionRun.findFirst({
      where: { tenantId, id },
      include: { product: { select: { id: true, sku: true, name: true } }, variant: { select: { id: true, label: true } }, warehouse: { select: { id: true, code: true, name: true } }, lines: { include: { material: { select: { id: true, sku: true, name: true, unit: true } } }, orderBy: { id: 'asc' } } },
    }));
    if (!r) throw new NotFoundException('Production run not found');
    return r;
  }

  private async productAndSize(tx: Tx, tenantId: string, productId: string, variantId: string | null) {
    const product = await tx.product.findFirst({ where: { tenantId, id: productId, isActive: true }, select: { id: true, kind: true, name: true } });
    if (!product) throw new NotFoundException('Product not found');
    if (product.kind !== ItemKind.PRODUCT) throw new BadRequestException('Only a finished product can be produced');
    const sizes = await tx.productVariant.findMany({ where: { tenantId, productId, isActive: true }, select: { id: true } });
    if (sizes.length && !variantId) throw new BadRequestException('Choose a size');
    if (variantId && !sizes.some((s) => s.id === variantId)) throw new BadRequestException('That size does not belong to this product');
    return { product, variantId };
  }

  /** The recipe for this product and size (its own, else the base one), or null. */
  private async plan(tx: Tx, tenantId: string, productId: string, variantId: string | null): Promise<Plan | null> {
    const list = await tx.recipe.findMany({ where: { tenantId, kind: RecipeKind.PRODUCT, productId, isActive: true }, include: { lines: true } });
    const r = pickRecipe(list, variantId);
    if (!r) return null;
    return { recipeId: r.id, batchQty: micro(r.batchQty), otherPerBatch: micro(r.otherCost) };
  }

  /** Graph for flatten(): the chosen recipe is registered as 'root'. */
  private async planGraph(tx: Tx, tenantId: string, plan: Plan): Promise<Map<string, MicroRecipe>> {
    const graph = await this.recipes.loadGraph(tx, tenantId, [plan.recipeId as string]);
    const root = graph.get(plan.recipeId as string) as MicroRecipe;
    graph.set('root', root);
    return graph;
  }

  private async describe(tx: Tx, tenantId: string, plan: Plan, out: bigint) {
    const need = flatten(await this.planGraph(tx, tenantId, plan), 'root', out);
    const items = await tx.product.findMany({ where: { tenantId, id: { in: [...need.keys()] } }, select: { id: true, sku: true, name: true, unit: true, costPrice: true } });
    const costs = new Map(items.map((i) => [i.id, i.costPrice === null ? null : micro(i.costPrice)] as [string, bigint | null]));
    const { total, missing } = costOf(need, costs);
    const other = mulDiv(plan.otherPerBatch, out, plan.batchQty);
    return {
      recipeId: plan.recipeId, qtyOut: fromMicro(out),
      lines: items.map((i) => ({ materialId: i.id, sku: i.sku, name: i.name, unit: i.unit, qty: fromMicro(need.get(i.id) ?? 0n), unitCost: i.costPrice === null ? null : i.costPrice.toString() })).sort((a, b) => a.name.localeCompare(b.name)),
      materialCost: fromMicro(total), otherCost: fromMicro(other), totalCost: fromMicro(total + other), unitCost: fromMicro(mulDiv(total + other, 1_000_000n, out)), materialsWithoutCost: missing,
    };
  }
}
