import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AttendanceDto, BulkShiftsDto, RejectTimesheetDto, RosterQueryDto, ShiftDto, SubmitTimesheetDto, TimesheetQueryDto, UpdateShiftDto } from './dto/shifts.dto';
import { attendanceRate, overlaps, totals } from './shifts-math';

const DAY1 = 86_400_000;
const day = (s?: string) => (s ? new Date(s.slice(0, 10) + 'T00:00:00Z') : undefined);
const today = () => day(new Date().toISOString())!;
const clean = (s?: string) => (s === undefined ? undefined : s.trim() || null);
const MAX_DAYS = 62;
type Tx = any;

/**
 * Staff rosters, attendance and timesheets. A shift is one person at one location for a stretch of a day; nobody can be on two
 * shifts at once. Attendance is marked after the day. A timesheet totals a person's marked shifts for a period; the database works out
 * the totals, and a second person approves it. Shifts on a submitted or approved timesheet are locked. The database repeats these rules.
 * Pay is not shown here: payroll reads approved timesheets.
 */
@Injectable()
export class ShiftsService {
  constructor(private readonly db: TenantPrismaService) {}

  private async place(tx: Tx, tenantId: string, id: string) {
    if (!(await tx.warehouse.findFirst({ where: { tenantId, id, isActive: true }, select: { id: true } }))) throw new BadRequestException('Location not found or not in use');
  }
  private async person(tx: Tx, tenantId: string, id: string) {
    const e = await tx.employee.findFirst({ where: { tenantId, id } });
    if (!e) throw new NotFoundException('Staff member not found');
    return e;
  }
  private async shift(tx: Tx, tenantId: string, id: string) {
    const s = await tx.shift.findFirst({ where: { tenantId, id } });
    if (!s) throw new NotFoundException('Shift not found');
    return s;
  }
  /** Staff who can be rostered must be active and the date must fall between hire and last working day. */
  private rosterable(e: any, date: Date) {
    if (e.status !== 'ACTIVE') throw new UnprocessableEntityException('Only active staff can be rostered');
    if (date.getTime() < day(new Date(e.hireDate).toISOString())!.getTime()) throw new UnprocessableEntityException('The shift is before the hire date');
    if (e.terminationDate && date.getTime() > day(new Date(e.terminationDate).toISOString())!.getTime()) throw new UnprocessableEntityException('The shift is after the last working day');
  }
  private async locked(tx: Tx, tenantId: string, employeeId: string, date: Date) {
    const t = await tx.timesheet.findFirst({ where: { tenantId, employeeId, status: { in: ['SUBMITTED', 'APPROVED'] }, periodStart: { lte: date }, periodEnd: { gte: date } }, select: { id: true } });
    if (t) throw new UnprocessableEntityException('That day is on a submitted or approved timesheet');
  }
  private async clash(tx: Tx, tenantId: string, employeeId: string, s: { shiftDate: Date; startMinute: number; durationMinutes: number }, ignoreId?: string, extra: any[] = []) {
    const near = await tx.shift.findMany({ where: { tenantId, employeeId, shiftDate: { gte: new Date(s.shiftDate.getTime() - 2 * DAY1), lte: new Date(s.shiftDate.getTime() + 2 * DAY1) } }, take: 50 });
    if ([...near, ...extra].some((o: any) => o.id !== ignoreId && overlaps(s, o))) throw new ConflictException('This person is already on another shift at that time');
  }

  async staff(tenantId: string) {
    return this.db.run(tenantId, (tx: Tx) => tx.employee.findMany({ where: { tenantId, status: 'ACTIVE' }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }], take: 2000,
      select: { id: true, employeeNumber: true, firstName: true, lastName: true, jobTitle: true, branchId: true } }));
  }

  roster(tenantId: string, q: RosterQueryDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const from = day(q.from) ?? today(), to = day(q.to) ?? new Date(from.getTime() + 6 * DAY1);
      if (to.getTime() < from.getTime()) throw new BadRequestException('The end is before the start');
      if ((to.getTime() - from.getTime()) / DAY1 > MAX_DAYS - 1) throw new BadRequestException(`Ask for at most ${MAX_DAYS} days at a time`);
      const where: any = { tenantId, shiftDate: { gte: from, lte: to } };
      if (q.warehouseId) where.warehouseId = q.warehouseId;
      if (q.employeeId) where.employeeId = q.employeeId;
      const shifts = await tx.shift.findMany({ where, orderBy: [{ shiftDate: 'asc' }, { startMinute: 'asc' }], take: 5000 });
      const names = await this.names(tx, tenantId, shifts.map((s: any) => s.employeeId));
      return shifts.map((s: any) => ({ ...s, employeeName: names.get(s.employeeId) ?? null }));
    });
  }
  private async names(tx: Tx, tenantId: string, ids: string[]) {
    const uniq = [...new Set(ids)];
    const m = new Map<string, string>();
    if (!uniq.length) return m;
    const rows = await tx.employee.findMany({ where: { tenantId, id: { in: uniq } }, select: { id: true, firstName: true, lastName: true } });
    for (const r of rows) m.set(r.id, `${r.firstName} ${r.lastName}`.trim());
    return m;
  }

  async createShift(p: TenantPrincipal, dto: ShiftDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const date = day(dto.shiftDate)!;
      await this.place(tx, p.tenantId, dto.warehouseId);
      this.rosterable(await this.person(tx, p.tenantId, dto.employeeId), date);
      await this.locked(tx, p.tenantId, dto.employeeId, date);
      await this.clash(tx, p.tenantId, dto.employeeId, { shiftDate: date, startMinute: dto.startMinute, durationMinutes: dto.durationMinutes });
      return tx.shift.create({ data: { tenantId: p.tenantId, employeeId: dto.employeeId, warehouseId: dto.warehouseId, shiftDate: date, startMinute: dto.startMinute, durationMinutes: dto.durationMinutes, label: dto.label.trim(), createdBy: p.userId } });
    }, { action: 'SHIFT_CREATED', entityType: 'Shift', entityId: (r: any) => r.id, metadata: (r: any) => ({ employeeId: r.employeeId, shiftDate: r.shiftDate }) });
  }

  /** Puts the same shift on several people over several days. Anything that cannot be rostered is skipped and reported; the rest goes ahead. */
  async createShifts(p: TenantPrincipal, dto: BulkShiftsDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.place(tx, p.tenantId, dto.warehouseId);
      const dates = [...new Set(dto.dates.map((d) => d.slice(0, 10)))].map((d) => day(d)!).sort((a, b) => a.getTime() - b.getTime());
      if (dates.length * dto.employeeIds.length > 500) throw new BadRequestException('At most 500 shifts at a time');
      const ids = [...new Set(dto.employeeIds)];
      const people = await tx.employee.findMany({ where: { tenantId: p.tenantId, id: { in: ids } } });
      const byId = new Map<string, any>(people.map((e: any) => [e.id, e]));
      const existing = await tx.shift.findMany({ where: { tenantId: p.tenantId, employeeId: { in: ids }, shiftDate: { gte: new Date(dates[0].getTime() - 2 * DAY1), lte: new Date(dates[dates.length - 1].getTime() + 2 * DAY1) } }, take: 20000 });
      const sheets = await tx.timesheet.findMany({ where: { tenantId: p.tenantId, employeeId: { in: ids }, status: { in: ['SUBMITTED', 'APPROVED'] }, periodEnd: { gte: dates[0] }, periodStart: { lte: dates[dates.length - 1] } } });
      const created: any[] = [], skipped: { employeeId: string; shiftDate: string; reason: string }[] = [];
      for (const id of ids) for (const date of dates) {
        const why = (reason: string) => skipped.push({ employeeId: id, shiftDate: date.toISOString().slice(0, 10), reason });
        const e = byId.get(id);
        if (!e) { why('Staff member not found'); continue; }
        try { this.rosterable(e, date); } catch (err: any) { why(err.message); continue; }
        if (sheets.some((t: any) => t.employeeId === id && t.periodStart <= date && t.periodEnd >= date)) { why('That day is on a submitted or approved timesheet'); continue; }
        const cand = { shiftDate: date, startMinute: dto.startMinute, durationMinutes: dto.durationMinutes };
        if (existing.some((o: any) => o.employeeId === id && overlaps(cand, o)) || created.some((o) => o.employeeId === id && overlaps(cand, o))) { why('Already on another shift at that time'); continue; }
        created.push({ tenantId: p.tenantId, employeeId: id, warehouseId: dto.warehouseId, ...cand, label: dto.label.trim(), createdBy: p.userId });
      }
      if (created.length) await tx.shift.createMany({ data: created });
      return { created: created.length, skipped };
    }, { action: 'SHIFTS_CREATED', entityType: 'Shift', entityId: () => 'roster', metadata: (r: any) => ({ created: r.created, skipped: r.skipped.length }) });
  }

  async updateShift(p: TenantPrincipal, id: string, dto: UpdateShiftDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const s = await this.shift(tx, p.tenantId, id);
      if (s.attendance !== 'SCHEDULED') throw new UnprocessableEntityException('A shift with attendance marked cannot be changed');
      const data: Record<string, unknown> = {};
      if (dto.warehouseId !== undefined) { await this.place(tx, p.tenantId, dto.warehouseId); data.warehouseId = dto.warehouseId; }
      if (dto.shiftDate !== undefined) data.shiftDate = day(dto.shiftDate);
      if (dto.startMinute !== undefined) data.startMinute = dto.startMinute;
      if (dto.durationMinutes !== undefined) data.durationMinutes = dto.durationMinutes;
      if (dto.label !== undefined) data.label = dto.label.trim();
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      const next = { shiftDate: (data.shiftDate as Date) ?? s.shiftDate, startMinute: (data.startMinute as number) ?? s.startMinute, durationMinutes: (data.durationMinutes as number) ?? s.durationMinutes };
      if (data.shiftDate) this.rosterable(await this.person(tx, p.tenantId, s.employeeId), next.shiftDate);
      await this.locked(tx, p.tenantId, s.employeeId, s.shiftDate);
      await this.locked(tx, p.tenantId, s.employeeId, next.shiftDate);
      await this.clash(tx, p.tenantId, s.employeeId, next, id);
      const done = await tx.shift.updateMany({ where: { tenantId: p.tenantId, id, attendance: 'SCHEDULED' }, data });
      if (done.count !== 1) throw new ConflictException('The shift changed; reload and try again');
      return this.shift(tx, p.tenantId, id);
    }, { action: 'SHIFT_UPDATED', entityType: 'Shift', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }

  async removeShift(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const s = await this.shift(tx, p.tenantId, id);
      if (s.attendance !== 'SCHEDULED') throw new UnprocessableEntityException('A shift with attendance marked cannot be removed');
      await this.locked(tx, p.tenantId, s.employeeId, s.shiftDate);
      const done = await tx.shift.deleteMany({ where: { tenantId: p.tenantId, id, attendance: 'SCHEDULED' } });
      if (done.count !== 1) throw new ConflictException('The shift changed; reload and try again');
      return { id, removed: true, employeeId: s.employeeId, shiftDate: s.shiftDate };
    }, { action: 'SHIFT_REMOVED', entityType: 'Shift', entityId: (r: any) => r.id, metadata: (r: any) => ({ employeeId: r.employeeId, shiftDate: r.shiftDate }) });
  }

  async markAttendance(p: TenantPrincipal, id: string, dto: AttendanceDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const s = await this.shift(tx, p.tenantId, id);
      const late = dto.lateMinutes ?? 0, ot = dto.overtimeMinutes ?? 0, came = dto.status === 'PRESENT' || dto.status === 'LATE';
      if (dto.status === 'LATE' && late === 0) throw new BadRequestException('A late arrival needs the minutes late');
      if (dto.status !== 'LATE' && late !== 0) throw new BadRequestException('Late minutes only go with a late arrival');
      if (late > s.durationMinutes) throw new BadRequestException('Late minutes cannot be longer than the shift');
      if (!came && (ot !== 0 || dto.clockInAt || dto.clockOutAt)) throw new BadRequestException('Overtime and clock times only go with someone who came in');
      if (dto.clockInAt && dto.clockOutAt && new Date(dto.clockOutAt) <= new Date(dto.clockInAt)) throw new BadRequestException('Clock out must be after clock in');
      if (s.shiftDate.getTime() > today().getTime() + DAY1) throw new UnprocessableEntityException('Attendance cannot be marked before the shift day');
      await this.locked(tx, p.tenantId, s.employeeId, s.shiftDate);
      const done = await tx.shift.updateMany({ where: { tenantId: p.tenantId, id }, data: { attendance: dto.status as any, lateMinutes: late, overtimeMinutes: ot, clockInAt: dto.clockInAt ? new Date(dto.clockInAt) : null, clockOutAt: dto.clockOutAt ? new Date(dto.clockOutAt) : null, note: clean(dto.note) ?? null, markedAt: new Date(), markedBy: p.userId } });
      if (done.count !== 1) throw new ConflictException('The shift changed; reload and try again');
      return this.shift(tx, p.tenantId, id);
    }, { action: 'SHIFT_ATTENDANCE_MARKED', entityType: 'Shift', entityId: (r: any) => r.id, metadata: (r: any) => ({ status: r.attendance }) });
  }

  timesheets(tenantId: string, q: TimesheetQueryDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const where: any = { tenantId };
      if (q.status) where.status = q.status;
      if (q.employeeId) where.employeeId = q.employeeId;
      if (q.from) where.periodEnd = { gte: day(q.from) };
      if (q.to) where.periodStart = { lte: day(q.to) };
      const rows = await tx.timesheet.findMany({ where, orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }], take: 500 });
      const names = await this.names(tx, tenantId, rows.map((r: any) => r.employeeId));
      return rows.map((r: any) => ({ ...r, employeeName: names.get(r.employeeId) ?? null }));
    });
  }
  getTimesheet(tenantId: string, id: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const t = await tx.timesheet.findFirst({ where: { tenantId, id } });
      if (!t) throw new NotFoundException('Timesheet not found');
      const shifts = await tx.shift.findMany({ where: { tenantId, employeeId: t.employeeId, shiftDate: { gte: t.periodStart, lte: t.periodEnd } }, orderBy: [{ shiftDate: 'asc' }, { startMinute: 'asc' }], take: 500 });
      const names = await this.names(tx, tenantId, [t.employeeId]);
      return { ...t, employeeName: names.get(t.employeeId) ?? null, shifts };
    });
  }

  async submitTimesheet(p: TenantPrincipal, dto: SubmitTimesheetDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const start = day(dto.periodStart)!, end = day(dto.periodEnd)!;
      if (end.getTime() < start.getTime()) throw new BadRequestException('The period ends before it starts');
      if ((end.getTime() - start.getTime()) / DAY1 > MAX_DAYS - 1) throw new BadRequestException(`A timesheet covers at most ${MAX_DAYS} days`);
      if (end.getTime() > today().getTime()) throw new UnprocessableEntityException('The period has not ended yet');
      await this.person(tx, p.tenantId, dto.employeeId);
      const clash = await tx.timesheet.findFirst({ where: { tenantId: p.tenantId, employeeId: dto.employeeId, status: { not: 'REJECTED' }, periodStart: { lte: end }, periodEnd: { gte: start } }, select: { id: true } });
      if (clash) throw new ConflictException('This person already has a timesheet covering part of that period');
      const shifts = await tx.shift.findMany({ where: { tenantId: p.tenantId, employeeId: dto.employeeId, shiftDate: { gte: start, lte: end } }, take: 500 });
      if (!shifts.length) throw new UnprocessableEntityException('There are no shifts in that period');
      const open = shifts.filter((s: any) => s.attendance === 'SCHEDULED').length;
      if (open) throw new UnprocessableEntityException(`Mark attendance on ${open} more shift${open === 1 ? '' : 's'} first`);
      const made = await tx.timesheet.create({ data: { tenantId: p.tenantId, employeeId: dto.employeeId, periodStart: start, periodEnd: end, submittedBy: p.userId } });
      return tx.timesheet.findFirst({ where: { tenantId: p.tenantId, id: made.id } });
    }, { action: 'TIMESHEET_SUBMITTED', entityType: 'Timesheet', entityId: (r: any) => r.id, metadata: (r: any) => ({ employeeId: r.employeeId, workedMinutes: r.workedMinutes }) });
  }
  async approveTimesheet(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const t = await tx.timesheet.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!t) throw new NotFoundException('Timesheet not found');
      if (t.status !== 'SUBMITTED') throw new UnprocessableEntityException('Only a submitted timesheet can be approved');
      if (t.submittedBy === p.userId) throw new ForbiddenException('A timesheet must be approved by someone other than the person who submitted it');
      const done = await tx.timesheet.updateMany({ where: { tenantId: p.tenantId, id, status: 'SUBMITTED' }, data: { status: 'APPROVED', decidedAt: new Date(), decidedBy: p.userId } });
      if (done.count !== 1) throw new ConflictException('The timesheet changed; reload and try again');
      return tx.timesheet.findFirst({ where: { tenantId: p.tenantId, id } });
    }, { action: 'TIMESHEET_APPROVED', entityType: 'Timesheet', entityId: (r: any) => r.id, metadata: (r: any) => ({ employeeId: r.employeeId, workedMinutes: r.workedMinutes }) });
  }
  async rejectTimesheet(p: TenantPrincipal, id: string, dto: RejectTimesheetDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const t = await tx.timesheet.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!t) throw new NotFoundException('Timesheet not found');
      if (t.status !== 'SUBMITTED') throw new UnprocessableEntityException('Only a submitted timesheet can be rejected');
      if (t.submittedBy === p.userId) throw new ForbiddenException('A timesheet must be decided by someone other than the person who submitted it');
      const done = await tx.timesheet.updateMany({ where: { tenantId: p.tenantId, id, status: 'SUBMITTED' }, data: { status: 'REJECTED', decidedAt: new Date(), decidedBy: p.userId, rejectReason: dto.reason.trim() } });
      if (done.count !== 1) throw new ConflictException('The timesheet changed; reload and try again');
      return tx.timesheet.findFirst({ where: { tenantId: p.tenantId, id } });
    }, { action: 'TIMESHEET_REJECTED', entityType: 'Timesheet', entityId: (r: any) => r.id, metadata: (r: any) => ({ employeeId: r.employeeId }) });
  }

  /** Attendance for a period, per person: how many shifts, how many came, late, absent, leave, overtime, hours and attendance rate. */
  attendance(tenantId: string, q: RosterQueryDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const to = day(q.to) ?? today(), from = day(q.from) ?? new Date(to.getTime() - 29 * DAY1);
      if ((to.getTime() - from.getTime()) / DAY1 > MAX_DAYS - 1) throw new BadRequestException(`Ask for at most ${MAX_DAYS} days at a time`);
      const where: any = { tenantId, shiftDate: { gte: from, lte: to } };
      if (q.warehouseId) where.warehouseId = q.warehouseId;
      const shifts = await tx.shift.findMany({ where, take: 20000 });
      const names = await this.names(tx, tenantId, shifts.map((s: any) => s.employeeId));
      const by = new Map<string, any[]>();
      for (const s of shifts) by.set(s.employeeId, [...(by.get(s.employeeId) ?? []), s]);
      const people = [...by].map(([employeeId, list]) => { const t = totals(list); return { employeeId, name: names.get(employeeId) ?? null, ...t, notMarked: list.filter((s: any) => s.attendance === 'SCHEDULED' && s.shiftDate.getTime() < today().getTime()).length, hours: Math.round((t.workedMinutes / 60) * 100) / 100, rate: attendanceRate(list) }; })
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
      return { from, to, ...totals(shifts), rate: attendanceRate(shifts), people };
    });
  }

  /** What needs a manager: past shifts nobody marked, timesheets waiting, today's roster, and staff with nothing rostered this coming week. */
  attention(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const t = today(), week = new Date(t.getTime() + 6 * DAY1);
      const [unmarked, waiting, todays, coming, staff] = await Promise.all([
        tx.shift.findMany({ where: { tenantId, attendance: 'SCHEDULED', shiftDate: { lt: t } }, orderBy: { shiftDate: 'asc' }, take: 50 }),
        tx.timesheet.findMany({ where: { tenantId, status: 'SUBMITTED' }, orderBy: { submittedAt: 'asc' }, take: 100 }),
        tx.shift.findMany({ where: { tenantId, shiftDate: t }, take: 2000 }),
        tx.shift.findMany({ where: { tenantId, shiftDate: { gte: t, lte: week } }, select: { employeeId: true }, take: 20000 }),
        tx.employee.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { id: true, firstName: true, lastName: true }, take: 2000 }),
      ]);
      const rostered = new Set(coming.map((s: any) => s.employeeId));
      const perPlace = new Map<string, number>();
      for (const s of todays) perPlace.set(s.warehouseId, (perPlace.get(s.warehouseId) ?? 0) + 1);
      const names = await this.names(tx, tenantId, [...unmarked.map((s: any) => s.employeeId), ...waiting.map((w: any) => w.employeeId)]);
      return {
        unmarked: unmarked.map((s: any) => ({ id: s.id, employeeId: s.employeeId, name: names.get(s.employeeId) ?? null, shiftDate: s.shiftDate, label: s.label })),
        timesheetsWaiting: waiting.map((w: any) => ({ id: w.id, employeeId: w.employeeId, name: names.get(w.employeeId) ?? null, periodStart: w.periodStart, periodEnd: w.periodEnd, submittedBy: w.submittedBy })),
        today: { shifts: todays.length, notYetMarked: todays.filter((s: any) => s.attendance === 'SCHEDULED').length, byLocation: [...perPlace].map(([warehouseId, shifts]) => ({ warehouseId, shifts })) },
        notRosteredThisWeek: staff.filter((e: any) => !rostered.has(e.id)).map((e: any) => ({ id: e.id, name: `${e.firstName} ${e.lastName}`.trim() })),
      };
    });
  }
}
