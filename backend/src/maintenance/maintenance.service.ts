import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { BreakdownDto, CancelJobDto, CompleteJobDto, EquipmentDto, JobQueryDto, MaintRangeDto, OpenJobDto, UpdateEquipmentDto, UpdateJobDto } from './dto/maintenance.dto';
import { DUE_SOON_DAYS, dueForPlanning, dueState, equipmentStatus, jobStats } from './maintenance-math';
const DAY1 = 86_400_000;

const D = (n: number) => new Prisma.Decimal(String(n));
const day = (s?: string) => (s ? new Date(s.slice(0, 10) + 'T00:00:00Z') : undefined);
const today = () => day(new Date().toISOString())!;
const clean = (s?: string) => (s === undefined ? undefined : s.trim() || null);
const LIVE = ['OPEN', 'IN_PROGRESS'];
type Tx = any;

/**
 * Maintenance of production equipment: planned services on a schedule and breakdown repairs, as jobs that go
 * open, in progress, done (or cancelled with a reason). Whether a machine is running, down or being serviced is worked out
 * from its open jobs. A job's cost is kept for reporting; the bill itself is booked as a supplier invoice, so it is not posted twice.
 * Nothing is deleted. The database repeats the important rules.
 */
@Injectable()
export class MaintenanceService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  private async place(tx: Tx, tenantId: string, id: string) {
    if (!(await tx.warehouse.findFirst({ where: { tenantId, id, isActive: true }, select: { id: true } }))) throw new BadRequestException('Location not found or not in use');
  }
  private async machine(tx: Tx, tenantId: string, id: string) {
    const e = await tx.equipment.findFirst({ where: { tenantId, id } });
    if (!e) throw new NotFoundException('Equipment not found');
    return e;
  }
  private async job(tx: Tx, tenantId: string, id: string) {
    const j = await tx.workOrder.findFirst({ where: { tenantId, id } });
    if (!j) throw new NotFoundException('Job not found');
    return j;
  }
  private view(e: any, live: any[]) {
    const due = dueState(e.lastServiceOn, e.everyDays, new Date());
    return { ...e, status: equipmentStatus(live), service: due, openJobs: live.length };
  }

  // ---- equipment
  equipment(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const [rows, live] = await Promise.all([tx.equipment.findMany({ where: { tenantId }, orderBy: { code: 'asc' }, take: 1000 }), tx.workOrder.findMany({ where: { tenantId, status: { in: LIVE } }, select: { equipmentId: true, kind: true, status: true }, take: 5000 })]);
      return rows.map((e: any) => this.view(e, live.filter((j: any) => j.equipmentId === e.id)));
    });
  }
  getEquipment(tenantId: string, id: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const e = await this.machine(tx, tenantId, id);
      const jobs = await tx.workOrder.findMany({ where: { tenantId, equipmentId: id }, orderBy: { openedAt: 'desc' }, take: 100 });
      return { ...this.view(e, jobs.filter((j: any) => LIVE.includes(j.status))), jobs, history: jobStats(jobs) };
    });
  }
  async createEquipment(p: TenantPrincipal, dto: EquipmentDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.place(tx, p.tenantId, dto.warehouseId);
      const last = day(dto.lastServiceOn);
      if (last && last.getTime() > today().getTime() + DAY1) throw new BadRequestException('The last service cannot be in the future');
      const code = (await this.numbers.issue(tx, p.tenantId, 'EQUIPMENT')).number;
      return tx.equipment.create({ data: { tenantId: p.tenantId, code, name: dto.name.trim(), type: dto.type.trim(), warehouseId: dto.warehouseId, serial: clean(dto.serial) ?? null, everyDays: dto.everyDays, lastServiceOn: last ?? null, createdBy: p.userId } });
    }, { action: 'EQUIPMENT_CREATED', entityType: 'Equipment', entityId: (r: any) => r.id });
  }
  async updateEquipment(p: TenantPrincipal, id: string, dto: UpdateEquipmentDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.machine(tx, p.tenantId, id);
      const data: Record<string, unknown> = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      if (dto.type !== undefined) data.type = dto.type.trim();
      if (dto.warehouseId !== undefined) { await this.place(tx, p.tenantId, dto.warehouseId); data.warehouseId = dto.warehouseId; }
      if (dto.serial !== undefined) data.serial = clean(dto.serial);
      if (dto.everyDays !== undefined) data.everyDays = dto.everyDays;
      if (dto.isActive !== undefined) data.isActive = dto.isActive;
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      if (dto.isActive === false && (await tx.workOrder.findFirst({ where: { tenantId: p.tenantId, equipmentId: id, status: { in: LIVE } }, select: { id: true } }))) throw new UnprocessableEntityException('Finish or cancel the open jobs before retiring this equipment');
      return tx.equipment.update({ where: { id }, data });
    }, { action: 'EQUIPMENT_UPDATED', entityType: 'Equipment', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }

  // ---- jobs
  workOrders(tenantId: string, q: JobQueryDto) {
    return this.db.run(tenantId, (tx: Tx) => tx.workOrder.findMany({ where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.kind ? { kind: q.kind } : {}), ...(q.equipmentId ? { equipmentId: q.equipmentId } : {}) }, orderBy: [{ openedAt: 'desc' }], take: 300 }));
  }
  private async open(tx: Tx, p: TenantPrincipal, kind: string, dto: { equipmentId: string; title: string; priority?: string; dueOn?: string; notes?: string }) {
    const e = await this.machine(tx, p.tenantId, dto.equipmentId);
    if (!e.isActive) throw new BadRequestException('That equipment is not in use');
    if (kind === 'PLANNED' && (await tx.workOrder.findFirst({ where: { tenantId: p.tenantId, equipmentId: e.id, kind: 'PLANNED', status: { in: LIVE } }, select: { id: true } }))) throw new ConflictException('This equipment already has a planned service open');
    const no = (await this.numbers.issue(tx, p.tenantId, 'MAINTENANCE_ORDER')).number;
    return tx.workOrder.create({ data: { tenantId: p.tenantId, no, equipmentId: e.id, kind: kind as any, title: dto.title.trim(), priority: (dto.priority ?? (kind === 'BREAKDOWN' ? 'HIGH' : 'NORMAL')) as any, dueOn: day(dto.dueOn) ?? null, notes: clean(dto.notes) ?? null, openedBy: p.userId } });
  }
  async openWorkOrder(p: TenantPrincipal, dto: OpenJobDto) {
    return this.db.runAudited(p.tenantId, p.userId, (tx: Tx) => this.open(tx, p, dto.kind, dto), { action: 'WORK_ORDER_OPENED', entityType: 'WorkOrder', entityId: (r: any) => r.id, metadata: (r: any) => ({ no: r.no, kind: r.kind }) });
  }
  async reportBreakdown(p: TenantPrincipal, dto: BreakdownDto) {
    return this.db.runAudited(p.tenantId, p.userId, (tx: Tx) => this.open(tx, p, 'BREAKDOWN', dto), { action: 'BREAKDOWN_REPORTED', entityType: 'WorkOrder', entityId: (r: any) => r.id, metadata: (r: any) => ({ no: r.no }) });
  }
  async updateWorkOrder(p: TenantPrincipal, id: string, dto: UpdateJobDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const j = await this.job(tx, p.tenantId, id);
      if (!LIVE.includes(j.status)) throw new UnprocessableEntityException('A finished or cancelled job cannot be changed');
      const data: Record<string, unknown> = {};
      if (dto.priority !== undefined) data.priority = dto.priority;
      if (dto.dueOn !== undefined) data.dueOn = day(dto.dueOn);
      if (dto.notes !== undefined) data.notes = clean(dto.notes);
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      const done = await tx.workOrder.updateMany({ where: { tenantId: p.tenantId, id, status: { in: LIVE } }, data });
      if (done.count !== 1) throw new ConflictException('The job changed; reload and try again');
      return this.job(tx, p.tenantId, id);
    }, { action: 'WORK_ORDER_UPDATED', entityType: 'WorkOrder', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }
  async startWorkOrder(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const j = await this.job(tx, p.tenantId, id);
      if (j.status !== 'OPEN') throw new UnprocessableEntityException('Only an open job can be started');
      const done = await tx.workOrder.updateMany({ where: { tenantId: p.tenantId, id, status: 'OPEN' }, data: { status: 'IN_PROGRESS', startedAt: new Date(), startedBy: p.userId } });
      if (done.count !== 1) throw new ConflictException('The job changed; reload and try again');
      return this.job(tx, p.tenantId, id);
    }, { action: 'WORK_ORDER_STARTED', entityType: 'WorkOrder', entityId: (r: any) => r.id });
  }
  async completeWorkOrder(p: TenantPrincipal, id: string, dto: CompleteJobDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const j = await this.job(tx, p.tenantId, id);
      if (j.status !== 'IN_PROGRESS') throw new UnprocessableEntityException('Start the job before finishing it');
      const data: Record<string, unknown> = { status: 'DONE', doneAt: new Date(), doneBy: p.userId, cost: D(dto.cost) };
      if (dto.notes !== undefined) data.notes = clean(dto.notes);
      const done = await tx.workOrder.updateMany({ where: { tenantId: p.tenantId, id, status: 'IN_PROGRESS' }, data });
      if (done.count !== 1) throw new ConflictException('The job changed; reload and try again');
      return this.job(tx, p.tenantId, id);
    }, { action: 'WORK_ORDER_COMPLETED', entityType: 'WorkOrder', entityId: (r: any) => r.id, metadata: (r: any) => ({ no: r.no, kind: r.kind }) });
  }
  async cancelWorkOrder(p: TenantPrincipal, id: string, dto: CancelJobDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const j = await this.job(tx, p.tenantId, id);
      if (!LIVE.includes(j.status)) throw new UnprocessableEntityException('A finished or cancelled job cannot be cancelled');
      const done = await tx.workOrder.updateMany({ where: { tenantId: p.tenantId, id, status: { in: LIVE } }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: dto.reason.trim() } });
      if (done.count !== 1) throw new ConflictException('The job changed; reload and try again');
      return this.job(tx, p.tenantId, id);
    }, { action: 'WORK_ORDER_CANCELLED', entityType: 'WorkOrder', entityId: (r: any) => r.id });
  }
  /** Opens a planned service for every piece of equipment that is due, overdue or never serviced and has none open. Safe to run twice. */
  async planDueServices(p: TenantPrincipal) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const [eq, live] = await Promise.all([tx.equipment.findMany({ where: { tenantId: p.tenantId, isActive: true }, take: 1000 }), tx.workOrder.findMany({ where: { tenantId: p.tenantId, status: { in: LIVE } }, select: { equipmentId: true, kind: true }, take: 5000 })]);
      const created: any[] = [];
      for (const e of dueForPlanning(eq, live, new Date())) {
        const due = dueState(e.lastServiceOn, e.everyDays, new Date());
        created.push(await this.open(tx, p, 'PLANNED', { equipmentId: e.id, title: 'Routine service', dueOn: due.nextDueOn ? due.nextDueOn.toISOString().slice(0, 10) : undefined }));
      }
      return { created: created.length, jobs: created };
    }, { action: 'DUE_SERVICES_PLANNED', entityType: 'WorkOrder', entityId: (r: any) => r.jobs[0]?.id ?? 'none', metadata: (r: any) => ({ created: r.created }) });
  }

  // ---- reports
  attention(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const now = new Date();
      const [eq, live] = await Promise.all([tx.equipment.findMany({ where: { tenantId, isActive: true }, take: 1000 }), tx.workOrder.findMany({ where: { tenantId, status: { in: LIVE } }, orderBy: { openedAt: 'asc' }, take: 1000 })]);
      const rows = eq.map((e: any) => ({ ...e, ...this.view(e, live.filter((j: any) => j.equipmentId === e.id)) }));
      const pick = (e: any) => ({ id: e.id, code: e.code, name: e.name, warehouseId: e.warehouseId, service: e.service });
      return {
        dueSoonDays: DUE_SOON_DAYS,
        down: rows.filter((e: any) => e.status === 'DOWN').map(pick),
        servicing: rows.filter((e: any) => e.status === 'SERVICING').map(pick),
        overdue: rows.filter((e: any) => e.service.key === 'overdue' || e.service.key === 'never').map(pick),
        dueSoon: rows.filter((e: any) => e.service.key === 'soon').map(pick),
        jobsPastDue: live.filter((j: any) => j.dueOn && j.dueOn.getTime() < now.getTime() - 86_400_000).map((j: any) => ({ id: j.id, no: j.no, title: j.title, dueOn: j.dueOn, status: j.status })),
        openJobs: live.length,
      };
    });
  }
  costs(tenantId: string, q: MaintRangeDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const to = day(q.to) ?? today(), from = day(q.from) ?? new Date(to.getTime() - 89 * 86_400_000);
      const [eq, jobs] = await Promise.all([tx.equipment.findMany({ where: { tenantId }, orderBy: { code: 'asc' }, take: 1000 }),
        tx.workOrder.findMany({ where: { tenantId, status: 'DONE', doneAt: { gte: from, lt: new Date(to.getTime() + 86_400_000) } }, take: 20000 })]);
      const per = eq.map((e: any) => ({ equipmentId: e.id, code: e.code, name: e.name, warehouseId: e.warehouseId, ...jobStats(jobs.filter((j: any) => j.equipmentId === e.id)) })).filter((r: any) => r.jobs);
      const places = new Map<string, number>();
      for (const r of per) places.set(r.warehouseId, Math.round(((places.get(r.warehouseId) ?? 0) + r.cost) * 100) / 100);
      return { from, to, ...jobStats(jobs), byLocation: [...places].map(([warehouseId, cost]) => ({ warehouseId, cost })), equipment: per, note: 'Costs are as recorded on finished jobs, in the company base currency. The bills themselves are booked as supplier invoices.' };
    });
  }
}
