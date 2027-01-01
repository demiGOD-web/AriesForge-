import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { mulDiv } from '../recipes/recipe-math';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { ReportDto } from './dto/production.dto';

const DAY = 86_400_000;
/** A leap year plus a little for clock changes. */
const MAX_DAYS = 370;
const PAGE = 500;

type Totals = { qty: bigint; planned: bigint; cost: bigint; plannedCost: bigint };
const zero = (): Totals => ({ qty: 0n, planned: 0n, cost: 0n, plannedCost: 0n });

/** Production reports, added up on the server from the posted runs. Cost is the material's cost when the run was posted. */
@Injectable()
export class ReportsService {
  constructor(private readonly db: TenantPrismaService) {}

  consumption(tenantId: string, q: ReportDto) {
    const { from, to } = this.period(q);
    const previousFrom = q.previousFrom ? new Date(q.previousFrom) : new Date(from.getTime() - (to.getTime() - from.getTime()));
    if (!(previousFrom.getTime() < from.getTime()) || from.getTime() - previousFrom.getTime() > MAX_DAYS * DAY) throw new BadRequestException('The period to compare with must start within a year before this one');
    return this.db.run(tenantId, async (tx) => {
      const rows = new Map<string, Totals & { materialId: string; warehouseId: string; warehouseName: string; runs: Set<string>; days: Set<number> }>();
      const previous = new Map<string, { qty: bigint; cost: bigint }>();
      const names = new Map<string, { name: string; unit: string }>();
      const runs = new Set<string>();
      await this.eachRun(tx, tenantId, previousFrom, to, q.warehouseId, (r) => {
        const current = r.producedAt >= from;
        for (const l of r.lines) {
          const used = micro(l.actualQty);
          const planned = micro(l.plannedQty);
          const unitCost = micro(l.unitCost);
          names.set(l.materialId, { name: l.material.name, unit: l.material.unit ?? '' });
          const key = `${r.warehouseId}:${l.materialId}`;
          if (!current) {
            const p = previous.get(key) ?? { qty: 0n, cost: 0n };
            previous.set(key, { qty: p.qty + used, cost: p.cost + mulDiv(used, unitCost, 1_000_000n) });
            continue;
          }
          const t = rows.get(key) ?? { ...zero(), materialId: l.materialId, warehouseId: r.warehouseId, warehouseName: r.warehouse.name, runs: new Set<string>(), days: new Set<number>() };
          t.qty += used; t.planned += planned;
          t.cost += mulDiv(used, unitCost, 1_000_000n); t.plannedCost += mulDiv(planned, unitCost, 1_000_000n);
          if (used > 0n) { t.runs.add(r.id); runs.add(r.id); t.days.add(Math.floor((r.producedAt.getTime() - from.getTime()) / DAY)); }
          rows.set(key, t);
        }
      });
      // A material used only in the previous period still needs a row, so the fall to zero shows.
      for (const key of previous.keys()) if (!rows.has(key)) {
        const [warehouseId, materialId] = key.split(':');
        rows.set(key, { ...zero(), materialId, warehouseId, warehouseName: '', runs: new Set(), days: new Set() });
      }
      return {
        runCount: runs.size,
        rows: [...rows].map(([key, t]) => ({
          materialId: t.materialId, ...(names.get(t.materialId) as { name: string; unit: string }),
          warehouseId: t.warehouseId, warehouseName: t.warehouseName,
          usedQty: fromMicro(t.qty), plannedQty: fromMicro(t.planned), cost: fromMicro(t.cost), plannedCost: fromMicro(t.plannedCost),
          previousQty: fromMicro(previous.get(key)?.qty ?? 0n), previousCost: fromMicro(previous.get(key)?.cost ?? 0n),
          runIds: [...t.runs], days: [...t.days],
        })),
      };
    });
  }

  /**
   * Good output against plan, per product and size. Only runs that were given a planned quantity are compared:
   * a run without one has no standard, so it must not count as over-production.
   */
  yield(tenantId: string, q: ReportDto) {
    const { from, to } = this.period(q);
    return this.db.run(tenantId, async (tx) => {
      const rows = new Map<string, { productId: string; name: string; runs: number; unplannedRuns: number; planned: bigint; goodPlanned: bigint; good: bigint; rejected: bigint }>();
      await this.eachRun(tx, tenantId, from, to, q.warehouseId, (r) => {
        const key = `${r.productId}:${r.variantId ?? ''}`;
        const t = rows.get(key) ?? { productId: r.productId, name: r.product.name + (r.variant ? ` · ${r.variant.label}` : ''), runs: 0, unplannedRuns: 0, planned: 0n, goodPlanned: 0n, good: 0n, rejected: 0n };
        const good = micro(r.qtyOut);
        const planned = r.plannedQty === null ? 0n : micro(r.plannedQty);
        t.runs++; t.good += good; t.rejected += micro(r.rejectedQty);
        if (planned > 0n) { t.planned += planned; t.goodPlanned += good; }
        else t.unplannedRuns++;
        rows.set(key, t);
      });
      return {
        rows: [...rows].map(([key, t]) => ({
          key, productId: t.productId, name: t.name, runs: t.runs, unplannedRuns: t.unplannedRuns,
          plannedQty: fromMicro(t.planned), goodQty: fromMicro(t.good), goodOfPlannedQty: fromMicro(t.goodPlanned), rejectedQty: fromMicro(t.rejected),
        })),
      };
    });
  }

  private period(q: ReportDto) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (!(from.getTime() < to.getTime())) throw new BadRequestException('The end of the period must be after its start');
    if (to.getTime() - from.getTime() > MAX_DAYS * DAY) throw new BadRequestException('A report covers one year at most');
    return { from, to };
  }

  /** Every run in [from, to), read in pages so a busy company is never cut off silently. */
  private async eachRun(tx: Prisma.TransactionClient, tenantId: string, from: Date, to: Date, warehouseId: string | undefined, use: (r: RunRow) => void) {
    for (let skip = 0; ; skip += PAGE) {
      const page = await tx.productionRun.findMany({
        where: { tenantId, producedAt: { gte: from, lt: to }, ...(warehouseId ? { warehouseId } : {}) },
        include: {
          lines: { include: { material: { select: { name: true, unit: true } } } },
          product: { select: { name: true } }, variant: { select: { label: true } }, warehouse: { select: { name: true } },
        },
        orderBy: [{ producedAt: 'asc' }, { id: 'asc' }], take: PAGE, skip,
      });
      for (const r of page) use(r as unknown as RunRow);
      if (page.length < PAGE) return;
    }
  }
}

type RunRow = {
  id: string; warehouseId: string; productId: string; variantId: string | null; producedAt: Date;
  qtyOut: Prisma.Decimal; plannedQty: Prisma.Decimal | null; rejectedQty: Prisma.Decimal;
  product: { name: string }; variant: { label: string } | null; warehouse: { name: string };
  lines: Array<{ materialId: string; plannedQty: Prisma.Decimal; actualQty: Prisma.Decimal; unitCost: Prisma.Decimal; material: { name: string; unit: string | null } }>;
};
