import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ItemKind, Prisma, RecipeKind } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { isUsable } from '../inventory/lot-math';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { flatten, pickRecipe } from '../recipes/recipe-math';
import { RecipesService } from '../recipes/recipes.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreatePlanDto, PLAN_STATUSES } from './dto/production.dto';

type Status = (typeof PLAN_STATUSES)[number];

/** Where a plan may go next. Completed and cancelled are final. */
export const NEXT_STATUS: Record<Status, Status[]> = {
  DRAFT: ['PLANNED', 'CANCELLED'],
  PLANNED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};
const OPEN: Status[] = ['DRAFT', 'PLANNED', 'IN_PROGRESS'];
/** Closed plans shown under the open ones. */
const CLOSED_SHOWN = 200;
const MAX_OPEN = 1000;

/**
 * Manufacturing planning (ported from the web app): a plan says what a bakery should make and by when, and shows whether
 * the usable stock covers the recipe. It never moves or reserves stock. Requirements are worked out when read, from the
 * recipe as it is now.
 */
@Injectable()
export class PlanningService {
  constructor(
    private readonly db: TenantPrismaService,
    private readonly recipes: RecipesService,
    private readonly ledger: StockLedgerService,
    private readonly numbers: DocumentNumberService,
  ) {}

  create(tenantId: string, userId: string, dto: CreatePlanDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: dto.warehouseId, isActive: true }, select: { id: true } });
      if (!warehouse) throw new NotFoundException('Location not found');
      const product = await tx.product.findFirst({ where: { tenantId, id: dto.productId, isActive: true }, select: { id: true, kind: true } });
      if (!product) throw new NotFoundException('Product not found');
      if (product.kind !== ItemKind.PRODUCT) throw new BadRequestException('Only a finished product can be planned');
      const sizes = await tx.productVariant.findMany({ where: { tenantId, productId: product.id, isActive: true }, select: { id: true } });
      const variantId = dto.variantId ?? null;
      if (sizes.length && !variantId) throw new BadRequestException('Choose a size');
      if (variantId && !sizes.some((s) => s.id === variantId)) throw new BadRequestException('That size does not belong to this product');
      const no = (await this.numbers.issue(tx, tenantId, 'PRODUCTION_PLAN')).number;
      return tx.productionPlan.create({
        data: { tenantId, no, warehouseId: warehouse.id, productId: product.id, variantId, qty: new Prisma.Decimal(fromMicro(micro(dto.qty))), dueDate: new Date(`${dto.dueDate}T00:00:00.000Z`), notes: dto.notes?.trim() || null, createdBy: userId },
      });
    }, { action: 'PRODUCTION_PLAN_CREATED', entityType: 'ProductionPlan', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, productId: r.productId, qty: r.qty.toString() }) });
  }

  setStatus(tenantId: string, userId: string, id: string, status: Status) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const cur = await tx.productionPlan.findFirst({ where: { tenantId, id } });
      if (!cur) throw new NotFoundException('Plan not found');
      if (!NEXT_STATUS[cur.status as Status].includes(status)) throw new BadRequestException(`A ${cur.status.toLowerCase().replace('_', ' ')} plan cannot be changed to ${status.toLowerCase().replace('_', ' ')}`);
      // The old status is in the WHERE, so two people changing the same plan cannot both succeed.
      const done = await tx.productionPlan.updateMany({ where: { tenantId, id, status: cur.status }, data: { status } });
      if (done.count !== 1) throw new ConflictException('This plan was just changed by someone else. Reload and try again.');
      return { id, no: cur.no, status, from: cur.status };
    }, { action: 'PRODUCTION_PLAN_STATUS', entityType: 'ProductionPlan', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, from: r.from, to: r.status }) });
  }

  /** All open plans with their material needs, the combined need per location, and the latest closed plans. */
  overview(tenantId: string) {
    return this.db.run(tenantId, async (tx) => {
      const include = {
        product: { select: { id: true, name: true, unit: true } }, variant: { select: { id: true, label: true } },
        warehouse: { select: { id: true, code: true, name: true } }, runs: { select: { qtyOut: true } },
      } as const;
      const open = await tx.productionPlan.findMany({ where: { tenantId, status: { in: OPEN } }, include, orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }], take: MAX_OPEN + 1 });
      if (open.length > MAX_OPEN) throw new BadRequestException(`More than ${MAX_OPEN} plans are open. Complete or cancel some first.`);
      const closed = await tx.productionPlan.findMany({ where: { tenantId, status: { in: ['COMPLETED', 'CANCELLED'] } }, include, orderBy: [{ updatedAt: 'desc' }], take: CLOSED_SHOWN });

      const recipeRows = open.length ? await tx.recipe.findMany({ where: { tenantId, kind: RecipeKind.PRODUCT, isActive: true, productId: { in: [...new Set(open.map((p) => p.productId))] } }, select: { id: true, productId: true, variantId: true, isActive: true } }) : [];
      const chosen = new Map(open.map((p) => [p.id, pickRecipe(recipeRows.filter((r) => r.productId === p.productId), p.variantId)?.id ?? null]));
      const graph = await this.recipes.loadGraph(tx, tenantId, [...chosen.values()].filter((x): x is string => !!x));

      const needs = new Map<string, Map<string, bigint>>();
      const errors = new Map<string, string>();
      for (const p of open) {
        const recipeId = chosen.get(p.id);
        if (!recipeId) continue;
        try { needs.set(p.id, flatten(graph, recipeId, micro(p.qty))); }
        catch (e) { errors.set(p.id, (e as Error).message); }
      }

      const byPlace = new Map<string, Map<string, bigint>>();
      for (const p of open) for (const [materialId, q] of needs.get(p.id) ?? []) {
        const place = byPlace.get(p.warehouseId) ?? new Map<string, bigint>();
        byPlace.set(p.warehouseId, place.set(materialId, (place.get(materialId) ?? 0n) + q));
      }
      const materialIds = [...new Set([...byPlace.values()].flatMap((m) => [...m.keys()]))];
      const materials = materialIds.length ? await tx.product.findMany({ where: { tenantId, id: { in: materialIds } }, select: { id: true, name: true, unit: true, tracksLots: true } }) : [];
      const byId = new Map(materials.map((m) => [m.id, m]));

      const stock = new Map<string, bigint>();
      for (const [warehouseId, place] of byPlace) for (const materialId of place.keys()) {
        stock.set(`${warehouseId}:${materialId}`, await this.usable(tx, tenantId, warehouseId, materialId, byId.get(materialId)?.tracksLots ?? false));
      }

      const line = (warehouseId: string, materialId: string, need: bigint) => {
        const available = stock.get(`${warehouseId}:${materialId}`) ?? 0n;
        return { materialId, name: byId.get(materialId)?.name ?? materialId, unit: byId.get(materialId)?.unit ?? '', need: fromMicro(need), available: fromMicro(available), shortage: fromMicro(need > available ? need - available : 0n) };
      };
      const sorted = (warehouseId: string, m: Map<string, bigint>) => [...m].map(([id, q]) => line(warehouseId, id, q)).sort((a, b) => a.name.localeCompare(b.name));

      const shape = (p: (typeof open)[number]) => ({
        id: p.id, no: p.no, status: p.status as Status, dueDate: p.dueDate.toISOString().slice(0, 10), notes: p.notes,
        warehouse: p.warehouse, product: p.product, variant: p.variant, qty: p.qty.toString(),
        madeQty: fromMicro(p.runs.reduce((s, r) => s + micro(r.qtyOut), 0n)), runCount: p.runs.length,
        hasRecipe: !!chosen.get(p.id), recipeError: errors.get(p.id) ?? null,
        materials: needs.has(p.id) ? sorted(p.warehouseId, needs.get(p.id) as Map<string, bigint>) : [],
      });
      const combined = [...byPlace].flatMap(([warehouseId, m]) => {
        const w = open.find((p) => p.warehouseId === warehouseId)?.warehouse;
        return sorted(warehouseId, m).map((l) => ({ ...l, warehouseId, warehouseName: w?.name ?? warehouseId }));
      });
      return { plans: [...open, ...closed].map(shape), combined };
    });
  }

  /** What can really be used at a place: expired, held and rejected lots do not count. */
  private async usable(tx: Prisma.TransactionClient, tenantId: string, warehouseId: string, materialId: string, tracksLots: boolean): Promise<bigint> {
    if (!tracksLots) {
      const q = micro(await this.ledger.onHand(tx, tenantId, warehouseId, materialId, null));
      return q > 0n ? q : 0n;
    }
    const lots = await tx.stockLot.findMany({ where: { tenantId, warehouseId, productId: materialId, variantId: null } });
    const balances = await this.ledger.lotBalances(tx, tenantId, lots.map((l) => l.id));
    const now = new Date();
    return lots.reduce((s, l) => {
      const q = balances.get(l.id) ?? 0n;
      return q > 0n && isUsable(l, now) ? s + q : s;
    }, 0n);
  }
}
