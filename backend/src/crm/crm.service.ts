import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { customerBalance } from '../receivables/receivables-balance';
import { ActivityDto, ActivityQueryDto, ConvertDto, LeadDto, LeadQueryDto, StageDto, TaskDto, TaskQueryDto, UpdateLeadDto, UpdateTaskDto } from './dto/crm.dto';
import { OPEN_STAGES, Stage, checkMove, emailKey, findDuplicates, isOverdue, leadWatch, pipelineSummary } from './crm-math';

const D = (n: number) => new Prisma.Decimal(String(n));
const clean = (s?: string) => (s === undefined ? undefined : s.trim() || null);
const HOUR = 3_600_000;
type Tx = any;

/**
 * Customer relations: leads through the sales pipeline, follow-up tasks, and the interaction log.
 * A lead is won only by becoming a customer (after a check for an existing one) and lost only with a reason.
 * Every change leaves a system entry in the log, and log entries are never edited or deleted.
 */
@Injectable()
export class CrmService {
  constructor(private readonly db: TenantPrismaService) {}

  private async owner(tx: Tx, tenantId: string, ownerId?: string) {
    if (ownerId && !(await tx.tenantMembership.findFirst({ where: { tenantId, userId: ownerId, isActive: true }, select: { id: true } }))) throw new BadRequestException('That owner is not an active member of this company');
  }
  private async target(tx: Tx, tenantId: string, type: string, id: string) {
    const found = type === 'LEAD' ? await tx.crmLead.findFirst({ where: { tenantId, id }, select: { id: true } }) : await tx.customer.findFirst({ where: { tenantId, id }, select: { id: true } });
    if (!found) throw new NotFoundException(type === 'LEAD' ? 'Lead not found' : 'Customer not found');
  }
  private when(iso: string | undefined, what: string) {
    const at = iso ? new Date(iso) : new Date();
    if (at.getTime() > Date.now() + HOUR) throw new BadRequestException(`${what} cannot be dated in the future`);
    return at;
  }
  private system(tx: Tx, p: TenantPrincipal, type: string, id: string, note: string, kind: string = 'STAGE_CHANGE') {
    return tx.crmActivity.create({ data: { tenantId: p.tenantId, entityType: type, entityId: id, kind, note: note.slice(0, 1000), at: new Date(), createdBy: p.userId, isSystem: true } });
  }
  private async lead(tx: Tx, tenantId: string, id: string) {
    const l = await tx.crmLead.findFirst({ where: { tenantId, id } });
    if (!l) throw new NotFoundException('Lead not found');
    return l;
  }

  // ---- leads
  leads(tenantId: string, q: LeadQueryDto) {
    return this.db.run(tenantId, (tx: Tx) => tx.crmLead.findMany({
      where: { tenantId, ...(q.stage ? { stage: q.stage } : {}), ...(q.ownerId ? { ownerId: q.ownerId } : {}),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { company: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }] } : {}) },
      orderBy: [{ updatedAt: 'desc' }], take: 300 }));
  }
  async getLead(tenantId: string, id: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const lead = await this.lead(tx, tenantId, id);
      const [tasks, activities] = await Promise.all([
        tx.crmTask.findMany({ where: { tenantId, entityType: 'LEAD', entityId: id }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.crmActivity.findMany({ where: { tenantId, entityType: 'LEAD', entityId: id }, orderBy: { at: 'desc' }, take: 100 })]);
      return { lead, tasks, activities };
    });
  }
  async createLead(p: TenantPrincipal, dto: LeadDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.owner(tx, p.tenantId, dto.ownerId);
      const candidate = { id: '', name: dto.name, company: dto.company, email: dto.email, phone: dto.phone };
      if (!dto.allowDuplicate) {
        const open = await tx.crmLead.findMany({ where: { tenantId: p.tenantId, stage: { in: OPEN_STAGES } }, select: { id: true, name: true, company: true, email: true, phone: true }, take: 5000 });
        const customers = await tx.customer.findMany({ where: { tenantId: p.tenantId }, select: { id: true, name: true, email: true, phone: true }, take: 5000 });
        const same = [...findDuplicates(candidate, open).map((d) => ({ kind: 'lead', id: d.row.id, name: d.row.name, why: d.why })), ...findDuplicates(candidate, customers).map((d) => ({ kind: 'customer', id: d.row.id, name: d.row.name, why: d.why }))];
        if (same.length) throw new ConflictException({ message: 'Someone like this is already on file', matches: same.slice(0, 5) });
      }
      const lead = await tx.crmLead.create({ data: { tenantId: p.tenantId, name: dto.name.trim(), company: clean(dto.company) ?? null, phone: clean(dto.phone) ?? null, email: emailKey(dto.email), segment: dto.segment ?? 'Retail', source: dto.source ?? null,
        priority: (dto.priority ?? 'NORMAL') as any, value: dto.value === undefined ? null : D(dto.value), ownerId: dto.ownerId ?? p.userId, notes: clean(dto.notes) ?? null, nextAt: dto.nextAt ? new Date(dto.nextAt) : null, createdBy: p.userId } });
      await this.system(tx, p, 'LEAD', lead.id, 'Lead created');
      return lead;
    }, { action: 'CRM_LEAD_CREATED', entityType: 'CrmLead', entityId: (r: any) => r.id });
  }
  async updateLead(p: TenantPrincipal, id: string, dto: UpdateLeadDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const l = await this.lead(tx, p.tenantId, id);
      if (l.stage === 'WON') throw new UnprocessableEntityException('This lead became a customer; edit the customer instead');
      await this.owner(tx, p.tenantId, dto.ownerId);
      const data: Record<string, unknown> = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      for (const k of ['company', 'phone', 'notes'] as const) if (dto[k] !== undefined) data[k] = clean(dto[k]);
      if (dto.email !== undefined) data.email = emailKey(dto.email);
      for (const k of ['segment', 'source', 'ownerId'] as const) if (dto[k] !== undefined) data[k] = dto[k];
      if (dto.priority !== undefined) data.priority = dto.priority;
      if (dto.value !== undefined) data.value = D(dto.value);
      if (dto.nextAt !== undefined) data.nextAt = new Date(dto.nextAt);
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      const done = await tx.crmLead.updateMany({ where: { tenantId: p.tenantId, id, stage: { not: 'WON' } }, data });
      if (done.count !== 1) throw new ConflictException('The lead changed while you were editing it; reload and try again');
      return tx.crmLead.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CRM_LEAD_UPDATED', entityType: 'CrmLead', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }
  async moveStage(p: TenantPrincipal, id: string, dto: StageDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const l = await this.lead(tx, p.tenantId, id);
      const to = dto.stage as Stage, from = l.stage as Stage;
      const refusal = checkMove(from, to, dto.lostReason);
      if (refusal) throw new UnprocessableEntityException(refusal);
      const lost = to === 'LOST';
      const done = await tx.crmLead.updateMany({ where: { tenantId: p.tenantId, id, stage: from }, data: { stage: to as any, lostReason: lost ? dto.lostReason!.trim() : null, lostAt: lost ? new Date() : null } });
      if (done.count !== 1) throw new ConflictException('The lead changed while you were moving it; reload and try again');
      await this.system(tx, p, 'LEAD', id, lost ? `Stage: ${from} → LOST (${dto.lostReason!.trim()})` : from === 'LOST' ? `Reopened as ${to}` : `Stage: ${from} → ${to}`);
      return tx.crmLead.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CRM_LEAD_STAGE_CHANGED', entityType: 'CrmLead', entityId: (r: any) => r.id, metadata: (r: any) => ({ stage: r.stage }) });
  }
  async convertLead(p: TenantPrincipal, id: string, dto: ConvertDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const l = await this.lead(tx, p.tenantId, id);
      if (l.stage === 'WON') throw new ConflictException('This lead is already a customer');
      if (l.stage === 'LOST') throw new UnprocessableEntityException('Reopen the lead before converting it');
      let customer: any;
      if (dto.customerId) {
        customer = await tx.customer.findFirst({ where: { tenantId: p.tenantId, id: dto.customerId } });
        if (!customer) throw new NotFoundException('Customer not found');
      } else {
        if (!dto.createAnyway) {
          const customers = await tx.customer.findMany({ where: { tenantId: p.tenantId }, select: { id: true, name: true, email: true, phone: true }, take: 5000 });
          const same = findDuplicates({ id: '', name: l.name, email: l.email, phone: l.phone }, customers);
          if (same.length) throw new ConflictException({ message: 'A customer like this already exists; link the lead to it or confirm a new customer', matches: same.slice(0, 5).map((d) => ({ id: d.row.id, name: d.row.name, why: d.why })) });
        }
        customer = await tx.customer.create({ data: { tenantId: p.tenantId, name: l.name, email: l.email, phone: l.phone } });
      }
      const done = await tx.crmLead.updateMany({ where: { tenantId: p.tenantId, id, stage: { in: OPEN_STAGES } }, data: { stage: 'WON', wonAt: new Date(), convertedCustomerId: customer.id, lostReason: null, lostAt: null } });
      if (done.count !== 1) throw new ConflictException('The lead changed while you were converting it; reload and try again');
      const moved = await tx.crmTask.updateMany({ where: { tenantId: p.tenantId, entityType: 'LEAD', entityId: id, status: 'OPEN' }, data: { entityType: 'CUSTOMER', entityId: customer.id } });
      await this.system(tx, p, 'LEAD', id, `Converted to customer ${customer.name}`);
      await this.system(tx, p, 'CUSTOMER', customer.id, `Came from lead ${l.name}${moved.count ? `; ${moved.count} open task(s) moved here` : ''}`, 'NOTE');
      return { lead: await tx.crmLead.findFirstOrThrow({ where: { tenantId: p.tenantId, id } }), customer, linkedExisting: !!dto.customerId, tasksMoved: moved.count };
    }, { action: 'CRM_LEAD_CONVERTED', entityType: 'CrmLead', entityId: (r: any) => r.lead.id, metadata: (r: any) => ({ customerId: r.customer.id, linkedExisting: r.linkedExisting }) });
  }

  // ---- tasks
  tasks(tenantId: string, q: TaskQueryDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const rows = await tx.crmTask.findMany({ where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.ownerId ? { ownerId: q.ownerId } : {}), ...(q.entityType ? { entityType: q.entityType } : {}), ...(q.entityId ? { entityId: q.entityId } : {}) }, orderBy: [{ status: 'asc' }, { dueAt: 'asc' }], take: 300 });
      const now = Date.now();
      return rows.map((t: any) => ({ ...t, overdue: isOverdue(t, now) }));
    });
  }
  async createTask(p: TenantPrincipal, dto: TaskDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.target(tx, p.tenantId, dto.entityType, dto.entityId);
      await this.owner(tx, p.tenantId, dto.ownerId);
      return tx.crmTask.create({ data: { tenantId: p.tenantId, title: dto.title.trim(), dueAt: dto.dueAt ? new Date(dto.dueAt) : null, entityType: dto.entityType as any, entityId: dto.entityId, priority: (dto.priority ?? 'NORMAL') as any, ownerId: dto.ownerId ?? p.userId, createdBy: p.userId } });
    }, { action: 'CRM_TASK_CREATED', entityType: 'CrmTask', entityId: (r: any) => r.id });
  }
  async updateTask(p: TenantPrincipal, id: string, dto: UpdateTaskDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const t = await tx.crmTask.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!t) throw new NotFoundException('Task not found');
      if (t.status === 'DONE') throw new UnprocessableEntityException('A finished task cannot be changed');
      await this.owner(tx, p.tenantId, dto.ownerId);
      const data: Record<string, unknown> = {};
      if (dto.title !== undefined) data.title = dto.title.trim();
      if (dto.dueAt !== undefined) data.dueAt = new Date(dto.dueAt);
      if (dto.priority !== undefined) data.priority = dto.priority;
      if (dto.ownerId !== undefined) data.ownerId = dto.ownerId;
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      const done = await tx.crmTask.updateMany({ where: { tenantId: p.tenantId, id, status: 'OPEN' }, data });
      if (done.count !== 1) throw new ConflictException('The task was finished while you were editing it');
      return tx.crmTask.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CRM_TASK_UPDATED', entityType: 'CrmTask', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }
  async completeTask(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const t = await tx.crmTask.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!t) throw new NotFoundException('Task not found');
      const done = await tx.crmTask.updateMany({ where: { tenantId: p.tenantId, id, status: 'OPEN' }, data: { status: 'DONE', completedAt: new Date(), completedBy: p.userId } });
      if (done.count !== 1) throw new ConflictException('The task is already finished');
      return tx.crmTask.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CRM_TASK_COMPLETED', entityType: 'CrmTask', entityId: (r: any) => r.id });
  }

  // ---- interaction log
  activities(tenantId: string, q: ActivityQueryDto) {
    return this.db.run(tenantId, (tx: Tx) => tx.crmActivity.findMany({ where: { tenantId, entityType: q.entityType, entityId: q.entityId }, orderBy: { at: 'desc' }, take: 200 }));
  }
  async logActivity(p: TenantPrincipal, dto: ActivityDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.target(tx, p.tenantId, dto.entityType, dto.entityId);
      const at = this.when(dto.at, 'An interaction');
      const row = await tx.crmActivity.create({ data: { tenantId: p.tenantId, entityType: dto.entityType as any, entityId: dto.entityId, kind: dto.kind as any, note: dto.note.trim(), at, createdBy: p.userId, isSystem: false } });
      if (dto.entityType === 'LEAD') await tx.crmLead.updateMany({ where: { tenantId: p.tenantId, id: dto.entityId, stage: { in: OPEN_STAGES } }, data: { updatedAt: new Date() } });
      return row;
    }, { action: 'CRM_ACTIVITY_LOGGED', entityType: 'CrmActivity', entityId: (r: any) => r.id, metadata: (r: any) => ({ kind: r.kind }) });
  }

  // ---- reports
  pipeline(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => pipelineSummary(await tx.crmLead.findMany({ where: { tenantId }, select: { stage: true, value: true, updatedAt: true, nextAt: true }, take: 20000 })));
  }
  watch(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const now = Date.now();
      const open = await tx.crmLead.findMany({ where: { tenantId, stage: { in: OPEN_STAGES } }, orderBy: { updatedAt: 'asc' }, take: 2000 });
      const leads = open.map((l: any) => ({ id: l.id, name: l.name, stage: l.stage, ownerId: l.ownerId, nextAt: l.nextAt, updatedAt: l.updatedAt, flag: leadWatch(l, now) })).filter((l: any) => l.flag);
      const overdue = (await tx.crmTask.findMany({ where: { tenantId, status: 'OPEN', dueAt: { lt: new Date(now) } }, orderBy: { dueAt: 'asc' }, take: 200 }));
      return { staleOrDueLeads: leads, overdueTasks: overdue };
    });
  }
  async customerOverview(tenantId: string, customerId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const customer = await tx.customer.findFirst({ where: { tenantId, id: customerId } });
      if (!customer) throw new NotFoundException('Customer not found');
      const [sales, last, tasks, activities, balance] = await Promise.all([
        tx.sale.aggregate({ where: { tenantId, customerId }, _count: { _all: true }, _sum: { baseTotal: true } }),
        tx.sale.findFirst({ where: { tenantId, customerId }, orderBy: { soldAt: 'desc' }, select: { soldAt: true } }),
        tx.crmTask.findMany({ where: { tenantId, entityType: 'CUSTOMER', entityId: customerId, status: 'OPEN' }, orderBy: { dueAt: 'asc' }, take: 50 }),
        tx.crmActivity.findMany({ where: { tenantId, entityType: 'CUSTOMER', entityId: customerId }, orderBy: { at: 'desc' }, take: 20 }),
        customerBalance(tx, tenantId, customerId)]);
      return { customer, salesCount: sales._count._all, salesTotal: sales._sum.baseTotal === null ? '0' : String(sales._sum.baseTotal), lastSaleAt: last?.soldAt ?? null, accountBalanceMicro: balance.toString(), openTasks: tasks, recentActivities: activities };
    });
  }
}
