import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CountAccess, accessFor, canDecide, canSee, placeAllowed } from './count-access';
import { CreateSheetDto } from './dto/sheet.dto';
import { auditorIds } from './count-spot';
import { parseCountPayload } from './sync-count.parse';

type Tx = Parameters<Parameters<TenantPrismaService['run']>[1]>[0];
const MAX_OPEN = 200;
const PROGRESS_SCAN = 5000;
const MISSING_SHOWN = 200;

/**
 * Count sheets: a manager says what must be counted at one place, by whom and by when. A sheet only tracks progress; the counts
 * themselves still arrive through sync and are still reviewed one by one. A line is "counted" once a count for that product code
 * and place code arrived after the sheet was created.
 */
@Injectable()
export class SyncSheetsService {
  constructor(private readonly db: TenantPrismaService) {}

  private async access(tx: Tx, p: TenantPrincipal): Promise<CountAccess> {
    const m = await tx.tenantMembership.findFirst({
      where: { tenantId: p.tenantId, userId: p.userId, isActive: true },
      select: { jobRole: true, locations: { select: { warehouseId: true } } },
    });
    return accessFor(p.role, m?.jobRole, (m?.locations ?? []).map((l: { warehouseId: string }) => l.warehouseId));
  }

  async create(p: TenantPrincipal, dto: CreateSheetDto) {
    const due = new Date(dto.dueDate);
    if (Number.isNaN(due.getTime())) throw new BadRequestException('Enter a valid due date.');
    return this.db.runAudited(p.tenantId, p.userId, async (tx, audit) => {
      const a = await this.access(tx, p);
      if (!canDecide(a)) throw new ForbiddenException('Your job cannot create count sheets.');
      if (!placeAllowed(a, dto.warehouseId)) throw new ForbiddenException('That place is not one of yours.');
      const wh = await tx.warehouse.findFirst({ where: { id: dto.warehouseId, isActive: true }, select: { id: true } });
      if (!wh) throw new NotFoundException('Place not found.');
      if (dto.assignedTo) {
        const who = await tx.tenantMembership.findFirst({ where: { tenantId: p.tenantId, userId: dto.assignedTo, isActive: true }, select: { id: true } });
        if (!who) throw new BadRequestException('The person to count does not exist.');
      }
      const open = await tx.countSheet.count({ where: { status: 'OPEN' } });
      if (open >= MAX_OPEN) throw new BadRequestException('Too many open count sheets. Close some first.');
      let productIds: string[];
      if (dto.productIds?.length) {
        const found = await tx.product.findMany({ where: { id: { in: dto.productIds }, isActive: true }, select: { id: true } });
        if (found.length !== dto.productIds.length) throw new BadRequestException('One of the products does not exist.');
        productIds = found.map((x: { id: string }) => x.id);
      } else {
        const rows = await tx.stockMovement.findMany({ where: { warehouseId: wh.id, product: { isActive: true } }, distinct: ['productId'], take: 1000, select: { productId: true } });
        productIds = rows.map((x: { productId: string }) => x.productId);
      }
      if (!productIds.length) throw new BadRequestException('There is nothing to count: choose products, or use a place that has stock.');
      const sheet = await tx.countSheet.create({
        data: { tenantId: p.tenantId, warehouseId: wh.id, title: dto.title.trim(), dueDate: due, assignedTo: dto.assignedTo ?? null, createdBy: p.userId },
        select: { id: true },
      });
      await tx.countSheetLine.createMany({ data: productIds.map((productId) => ({ tenantId: p.tenantId, sheetId: sheet.id, productId })) });
      audit.set({ sheetId: sheet.id, lines: productIds.length });
      return { id: sheet.id, lines: productIds.length };
    }, { action: 'COUNT_SHEET_CREATED', entityType: 'CountSheet', entityId: (r) => r.id, metadata: (r) => ({ lines: r.lines }) });
  }

  /** What the create form needs: the places this person may make sheets for, and the people who can be asked to count. */
  async options(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const a = await this.access(tx, p);
      if (!canDecide(a)) return { places: [], people: [] };
      const places = a.allPlaces
        ? await tx.warehouse.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 1000, select: { id: true, code: true, name: true } })
        : a.places.size ? await tx.warehouse.findMany({ where: { id: { in: [...a.places] }, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }) : [];
      const members = await tx.tenantMembership.findMany({ where: { tenantId: p.tenantId, isActive: true }, orderBy: { createdAt: 'asc' }, take: 500, select: { userId: true, user: { select: { firstName: true, lastName: true } } } });
      return { places, people: members.map((m: { userId: string; user: { firstName: string; lastName: string } }) => ({ userId: m.userId, name: `${m.user.firstName} ${m.user.lastName}`.trim() })) };
    });
  }

  async close(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const a = await this.access(tx, p);
      if (!canDecide(a)) throw new ForbiddenException('Your job cannot close count sheets.');
      const s = await tx.countSheet.findFirst({ where: { id }, select: { id: true, warehouseId: true, status: true } });
      if (!s) throw new NotFoundException('Count sheet not found.');
      if (!placeAllowed(a, s.warehouseId)) throw new ForbiddenException('That place is not one of yours.');
      if (s.status === 'CLOSED') return { id: s.id, status: 'CLOSED' as const };
      await tx.countSheet.update({ where: { id: s.id }, data: { status: 'CLOSED', closedAt: new Date() } });
      return { id: s.id, status: 'CLOSED' as const };
    }, { action: 'COUNT_SHEET_CLOSED', entityType: 'CountSheet', entityId: (r) => r.id, metadata: () => ({}) });
  }

  /** Sheets the person may see (their places, or assigned to them) with how much has been counted. Open sheets first. */
  async list(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => this.sheetsFor(tx, p, await this.access(tx, p)));
  }

  /**
   * One line per place the person can see: counts waiting for review, open sheets and how much of them is counted, overdue
   * sheets and when the last count arrived. For managers, finance and auditors who watch many outlets, bakeries and warehouses.
   */
  async overview(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const a = await this.access(tx, p);
      if (!canSee(a)) throw new ForbiddenException('Your job cannot see the count overview.');
      const places: { id: string; code: string; name: string }[] = a.allPlaces
        ? await tx.warehouse.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 1000, select: { id: true, code: true, name: true } })
        : a.places.size ? await tx.warehouse.findMany({ where: { id: { in: [...a.places] }, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }) : [];
      if (!places.length) return [];
      const sheets = (await this.sheetsFor(tx, p, a)).filter((s: { status: string }) => s.status === 'OPEN');
      const spot = await auditorIds(tx, p.tenantId);
      const changes = await tx.syncChange.findMany({
        where: { entityType: 'STOCK_COUNT', op: 'CREATE', ...(spot.length ? { NOT: { userId: { in: spot } } } : {}), OR: places.map((w) => ({ payload: { path: ['locationCode'], equals: w.code } })) },
        orderBy: { serverSeq: 'desc' }, take: PROGRESS_SCAN, select: { payload: true, receivedAt: true, userId: true, review: { select: { id: true } } },
      });
      const stats = new Map<string, { waiting: number; last: Date | null }>();
      for (const c of changes as { payload: unknown; receivedAt: Date; userId: string; review: { id: string } | null }[]) {
        if (spot.includes(c.userId)) continue;
        const r = parseCountPayload(c.payload);
        if (!r.ok) continue;
        const cur = stats.get(r.value.locationCode) ?? { waiting: 0, last: null };
        if (!c.review) cur.waiting++;
        if (!cur.last || c.receivedAt > cur.last) cur.last = c.receivedAt;
        stats.set(r.value.locationCode, cur);
      }
      return places.map((w) => {
        const mine = sheets.filter((s: { warehouse: { code: string } }) => s.warehouse.code === w.code) as { total: number; counted: number; overdue: boolean }[];
        const st = stats.get(w.code);
        return {
          warehouse: { id: w.id, code: w.code, name: w.name }, waitingForReview: st?.waiting ?? 0, lastCountAt: st?.last ?? null,
          openSheets: mine.length, itemsTotal: mine.reduce((n, s) => n + s.total, 0), itemsCounted: mine.reduce((n, s) => n + s.counted, 0), overdueSheets: mine.filter((s) => s.overdue).length,
        };
      });
    });
  }

  private async sheetsFor(tx: Tx, p: TenantPrincipal, a: CountAccess) {
    {
      const seesPlaces = canSee(a);
      const where = seesPlaces
        ? (a.allPlaces ? {} : { OR: [{ warehouseId: { in: [...a.places] } }, { assignedTo: p.userId }] })
        : { assignedTo: p.userId };
      const sheets = await tx.countSheet.findMany({
        where, orderBy: [{ status: 'asc' }, { dueDate: 'asc' }], take: 100,
        select: { id: true, title: true, dueDate: true, assignedTo: true, status: true, createdAt: true, warehouse: { select: { code: true, name: true } }, lines: { select: { product: { select: { sku: true, name: true } } } } },
      });
      if (!sheets.length) return [];
      const codes = [...new Set(sheets.map((s: { warehouse: { code: string } }) => s.warehouse.code))];
      const since = new Date(Math.min(...sheets.map((s: { createdAt: Date }) => s.createdAt.getTime())));
      const spot = await auditorIds(tx, p.tenantId);
      const changes = await tx.syncChange.findMany({
        // An auditor's spot check does not count as the regular count a sheet is waiting for.
        where: { entityType: 'STOCK_COUNT', op: 'CREATE', receivedAt: { gte: since }, ...(spot.length ? { NOT: { userId: { in: spot } } } : {}), OR: codes.map((c) => ({ payload: { path: ['locationCode'], equals: c } })) },
        orderBy: { serverSeq: 'desc' }, take: PROGRESS_SCAN, select: { payload: true, receivedAt: true },
      });
      const counts = changes.flatMap((c: { payload: unknown; receivedAt: Date }) => {
        const r = parseCountPayload(c.payload);
        return r.ok ? [{ sku: r.value.itemCode, place: r.value.locationCode, at: c.receivedAt.getTime() }] : [];
      });
      const now = Date.now();
      return sheets.map((s: { id: string; title: string; dueDate: Date; assignedTo: string | null; status: string; createdAt: Date; warehouse: { code: string; name: string }; lines: { product: { sku: string; name: string } }[] }) => {
        const done = new Set(counts.filter((c: { place: string; at: number }) => c.place === s.warehouse.code && c.at >= s.createdAt.getTime()).map((c: { sku: string }) => c.sku));
        const missing = s.lines.filter((l) => !done.has(l.product.sku)).map((l) => ({ sku: l.product.sku, name: l.product.name }));
        return {
          id: s.id, title: s.title, dueDate: s.dueDate, assignedTo: s.assignedTo, status: s.status, warehouse: s.warehouse,
          total: s.lines.length, counted: s.lines.length - missing.length, missing: missing.slice(0, MISSING_SHOWN),
          overdue: s.status === 'OPEN' && s.dueDate.getTime() < now && missing.length > 0,
        };
      });
    }
  }
}
