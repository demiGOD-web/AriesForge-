// Staff shifts: the rules as sums, and the service against in-memory stand-ins.
// Database rules are in test/sql/shifts-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const M = loadTs('src/shifts/shifts-math.ts', {});
const DAY = 86_400_000;
const midnight = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + n * DAY); };
const iso = (n) => midnight(n).toISOString().slice(0, 10);
const sh = (n, start, dur, extra = {}) => ({ shiftDate: midnight(n), startMinute: start, durationMinutes: dur, attendance: 'SCHEDULED', lateMinutes: 0, overtimeMinutes: 0, ...extra });

test('shifts clash when they overlap, including a night shift into the next morning; touching ends do not clash', () => {
  assert.equal(M.overlaps(sh(0, 360, 480), sh(0, 600, 240)), true);
  assert.equal(M.overlaps(sh(0, 360, 480), sh(0, 840, 120)), false);
  assert.equal(M.overlaps(sh(0, 1320, 480), sh(1, 300, 120)), true);
  assert.equal(M.overlaps(sh(0, 1320, 480), sh(1, 480, 120)), false);
  assert.equal(M.overlaps(sh(0, 360, 480), sh(1, 360, 480)), false);
});
test('minutes worked: the shift less lateness plus overtime, nothing for absence or leave', () => {
  assert.equal(M.minutesWorked(sh(0, 0, 480, { attendance: 'PRESENT' })), 480);
  assert.equal(M.minutesWorked(sh(0, 0, 480, { attendance: 'LATE', lateMinutes: 30, overtimeMinutes: 60 })), 510);
  assert.equal(M.minutesWorked(sh(0, 0, 480, { attendance: 'ABSENT' })), 0);
  assert.equal(M.minutesWorked(sh(0, 0, 480, { attendance: 'ON_LEAVE' })), 0);
  assert.equal(M.minutesWorked(sh(0, 0, 480)), 0);
});
test('totals and attendance rate leave out leave and unmarked shifts from the rate', () => {
  const list = [sh(-4, 0, 480, { attendance: 'PRESENT' }), sh(-3, 0, 480, { attendance: 'LATE', lateMinutes: 15 }), sh(-2, 0, 480, { attendance: 'ABSENT' }), sh(-1, 0, 480, { attendance: 'ON_LEAVE' }), sh(0, 0, 480)];
  assert.deepEqual(M.totals(list), { shifts: 5, daysWorked: 2, late: 1, absent: 1, leave: 1, overtimeMinutes: 0, workedMinutes: 480 + 465 });
  assert.equal(M.attendanceRate(list), 67);
  assert.equal(M.attendanceRate([sh(0, 0, 60)]), null);
  assert.equal(M.hhmm(1320), '22:00'); assert.equal(M.hhmm(1500), '01:00'); assert.equal(M.hhmm(5), '00:05');
});

const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : m.message); this.name = String(name); } }); return stable.get(name); } });
const Svc = loadTs('src/shifts/shifts.service.ts', { '@nestjs/common': nest, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, './shifts-math': M });
const when = (d) => d.getTime();
function world() {
  const S = { shifts: [], sheets: [], n: 0, audited: [] };
  const emps = [
    { id: 'p1', status: 'ACTIVE', hireDate: midnight(-300), terminationDate: null, firstName: 'Ann', lastName: 'One' },
    { id: 'p2', status: 'ACTIVE', hireDate: midnight(-300), terminationDate: null, firstName: 'Bob', lastName: 'Two' },
    { id: 'p3', status: 'TERMINATED', hireDate: midnight(-300), terminationDate: midnight(-20), firstName: 'Di', lastName: 'Four' },
  ];
  const ok = (r, w) => Object.entries(w).every(([k, v]) => {
    if (k === 'tenantId') return true;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(r[k]);
      if ('not' in v) return r[k] !== v.not;
      if ('gte' in v || 'lte' in v || 'lt' in v) return (v.gte === undefined || when(r[k]) >= when(v.gte)) && (v.lte === undefined || when(r[k]) <= when(v.lte)) && (v.lt === undefined || when(r[k]) < when(v.lt));
      return true;
    }
    if (v instanceof Date) return r[k] instanceof Date && when(r[k]) === when(v);
    return r[k] === v;
  });
  const find = (l, w) => l.find((r) => ok(r, w)) ?? null;
  const tx = {
    warehouse: { findFirst: async ({ where }) => (where.id === 'w1' ? { id: 'w1' } : null) },
    employee: { findFirst: async ({ where }) => find(emps, where), findMany: async ({ where }) => emps.filter((e) => ok(e, { ...where, tenantId: undefined })) },
    shift: {
      findFirst: async ({ where }) => find(S.shifts, where),
      findMany: async ({ where }) => S.shifts.filter((s) => { const { tenantId, ...w } = where; return ok(s, w); }),
      create: async ({ data }) => { const r = { id: 's' + ++S.n, attendance: 'SCHEDULED', lateMinutes: 0, overtimeMinutes: 0, ...data }; S.shifts.push(r); return r; },
      createMany: async ({ data }) => { data.forEach((d) => S.shifts.push({ id: 's' + ++S.n, attendance: 'SCHEDULED', lateMinutes: 0, overtimeMinutes: 0, ...d })); return { count: data.length }; },
      updateMany: async ({ where, data }) => { const rs = S.shifts.filter((r) => ok(r, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; },
      deleteMany: async ({ where }) => { const rs = S.shifts.filter((r) => ok(r, where)); S.shifts = S.shifts.filter((r) => !rs.includes(r)); return { count: rs.length }; },
    },
    timesheet: {
      findFirst: async ({ where }) => { const { periodStart, periodEnd, ...w } = where; return S.sheets.find((t) => ok(t, w) && (!periodStart || when(t.periodStart) <= when(periodStart.lte ?? t.periodStart)) && (!periodEnd || when(t.periodEnd) >= when(periodEnd.gte ?? t.periodEnd))) ?? null; },
      create: async ({ data }) => { const r = { id: 't' + ++S.n, status: 'SUBMITTED', ...data }; S.sheets.push(r); return r; },
      updateMany: async ({ where, data }) => { const rs = S.sheets.filter((r) => ok(r, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; },
      findMany: async () => S.sheets,
    },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  return { S, svc: new Svc.ShiftsService(db) };
}
const boss = { tenantId: 'T', userId: 'boss' }, other = { tenantId: 'T', userId: 'other' };
const base = { employeeId: 'p1', warehouseId: 'w1', startMinute: 360, durationMinutes: 480, label: ' Morning ' };

test('a shift needs a real location and an active person inside their employment dates', async () => {
  const w = world();
  await assert.rejects(() => w.svc.createShift(boss, { ...base, warehouseId: 'nope', shiftDate: iso(-5) }), /Location not found/);
  await assert.rejects(() => w.svc.createShift(boss, { ...base, employeeId: 'nobody', shiftDate: iso(-5) }), /Staff member not found/);
  await assert.rejects(() => w.svc.createShift(boss, { ...base, employeeId: 'p3', shiftDate: iso(-30) }), /Only active staff/);
  await assert.rejects(() => w.svc.createShift(boss, { ...base, shiftDate: iso(-400) }), /before the hire date/);
  const s = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) }); assert.equal(s.label, 'Morning'); assert.equal(s.createdBy, 'boss');
});
test('nobody can be on two shifts at once, but a shift can follow another', async () => {
  const w = world();
  await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) });
  await assert.rejects(() => w.svc.createShift(boss, { ...base, shiftDate: iso(-5), startMinute: 600, durationMinutes: 240 }), /already on another shift/);
  await w.svc.createShift(boss, { ...base, shiftDate: iso(-5), startMinute: 840, durationMinutes: 120 });
  await w.svc.createShift(boss, { ...base, employeeId: 'p2', shiftDate: iso(-5) });
  await w.svc.createShift(boss, { ...base, employeeId: 'p2', shiftDate: iso(-4), startMinute: 1320 });
  await assert.rejects(() => w.svc.createShift(boss, { ...base, employeeId: 'p2', shiftDate: iso(-3), startMinute: 300, durationMinutes: 120 }), /already on another shift/);
});
test('rostering many at once skips what cannot be done and reports why', async () => {
  const w = world();
  await w.svc.createShift(boss, { ...base, shiftDate: iso(-3) });
  const r = await w.svc.createShifts(boss, { employeeIds: ['p1', 'p2', 'p3', 'ghost'], dates: [iso(-3), iso(-2), iso(-2)], warehouseId: 'w1', startMinute: 360, durationMinutes: 480, label: 'Morning' });
  assert.equal(r.created, 3);
  const why = Object.fromEntries(r.skipped.map((x) => [x.employeeId + x.shiftDate, x.reason]));
  assert.match(why['p1' + iso(-3)], /Already on another shift/); assert.match(why['p3' + iso(-2)], /Only active staff/); assert.match(why['ghost' + iso(-2)], /not found/);
  await assert.rejects(() => w.svc.createShifts(boss, { employeeIds: ['p1'], dates: [iso(0)], warehouseId: 'nope', startMinute: 0, durationMinutes: 60, label: 'x' }), /Location not found/);
});
test('moving and removing work only before attendance is marked', async () => {
  const w = world();
  const a = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) }), b = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5), startMinute: 840, durationMinutes: 120 });
  await assert.rejects(() => w.svc.updateShift(boss, a.id, {}), /Nothing to change/);
  await assert.rejects(() => w.svc.updateShift(boss, a.id, { durationMinutes: 600 }), /already on another shift/);
  assert.equal((await w.svc.updateShift(boss, a.id, { startMinute: 300 })).startMinute, 300);
  await w.svc.markAttendance(boss, a.id, { status: 'PRESENT' });
  await assert.rejects(() => w.svc.updateShift(boss, a.id, { startMinute: 360 }), /cannot be changed/);
  await assert.rejects(() => w.svc.removeShift(boss, a.id), /cannot be removed/);
  assert.equal((await w.svc.removeShift(boss, b.id)).removed, true); assert.equal(w.S.shifts.length, 1);
  await assert.rejects(() => w.svc.updateShift(boss, 'nope', { label: 'x' }), /Shift not found/);
});
test('attendance rules: late needs minutes, absence carries no overtime, clock times in order, no marking ahead of the day', async () => {
  const w = world();
  const a = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) });
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'LATE' }), /needs the minutes late/);
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'PRESENT', lateMinutes: 5 }), /Late minutes only/);
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'LATE', lateMinutes: 600 }), /longer than the shift/);
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'ABSENT', overtimeMinutes: 30 }), /only go with someone who came in/);
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'PRESENT', clockInAt: '2026-01-01T10:00:00Z', clockOutAt: '2026-01-01T09:00:00Z' }), /Clock out must be after/);
  const m = await w.svc.markAttendance(boss, a.id, { status: 'LATE', lateMinutes: 20, overtimeMinutes: 30, note: ' bus ' });
  assert.deepEqual([m.attendance, m.lateMinutes, m.overtimeMinutes, m.note, m.markedBy], ['LATE', 20, 30, 'bus', 'boss']);
  const future = await w.svc.createShift(boss, { ...base, shiftDate: iso(10) });
  await assert.rejects(() => w.svc.markAttendance(boss, future.id, { status: 'PRESENT' }), /before the shift day/);
});
test('a timesheet needs finished days with every shift marked, and a second person to decide it', async () => {
  const w = world();
  const a = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) });
  const span = { employeeId: 'p1', periodStart: iso(-6), periodEnd: iso(-1) };
  await assert.rejects(() => w.svc.submitTimesheet(boss, { ...span, periodEnd: iso(3) }), /not ended yet/);
  await assert.rejects(() => w.svc.submitTimesheet(boss, { ...span, periodEnd: iso(-8) }), /ends before it starts/);
  await assert.rejects(() => w.svc.submitTimesheet(boss, { ...span, periodStart: iso(-90) }), /at most 62 days/);
  await assert.rejects(() => w.svc.submitTimesheet(boss, { ...span, employeeId: 'p2' }), /no shifts in that period/);
  await assert.rejects(() => w.svc.submitTimesheet(boss, span), /Mark attendance on 1 more shift first/);
  await w.svc.markAttendance(boss, a.id, { status: 'PRESENT' });
  const t = await w.svc.submitTimesheet(boss, span); assert.equal(t.status, 'SUBMITTED'); assert.equal(t.submittedBy, 'boss');
  await assert.rejects(() => w.svc.submitTimesheet(other, span), /already has a timesheet/);
  await assert.rejects(() => w.svc.approveTimesheet(boss, t.id), /someone other than the person who submitted/);
  await assert.rejects(() => w.svc.rejectTimesheet(boss, t.id, { reason: 'x' }), /someone other/);
  await assert.rejects(() => w.svc.markAttendance(boss, a.id, { status: 'ABSENT' }), /submitted or approved timesheet/);
  await assert.rejects(() => w.svc.removeShift(boss, a.id), /cannot be removed/);
  const ok = await w.svc.approveTimesheet(other, t.id); assert.deepEqual([ok.status, ok.decidedBy], ['APPROVED', 'other']);
  await assert.rejects(() => w.svc.approveTimesheet(other, t.id), /Only a submitted timesheet/);
  await assert.rejects(() => w.svc.approveTimesheet(other, 'nope'), /Timesheet not found/);
});
test('a rejected timesheet gives its days back and needs a reason', async () => {
  const w = world();
  const a = await w.svc.createShift(boss, { ...base, shiftDate: iso(-5) });
  await w.svc.markAttendance(boss, a.id, { status: 'PRESENT' });
  const t = await w.svc.submitTimesheet(boss, { employeeId: 'p1', periodStart: iso(-6), periodEnd: iso(-1) });
  const r = await w.svc.rejectTimesheet(other, t.id, { reason: ' Wrong hours ' }); assert.deepEqual([r.status, r.rejectReason], ['REJECTED', 'Wrong hours']);
  const again = await w.svc.markAttendance(boss, a.id, { status: 'ABSENT' }); assert.equal(again.attendance, 'ABSENT');
});
test('only managers plan and decide; accountants read; floor staff have no access; every change is audited', () => {
  const c = fs.readFileSync(path.join(root, 'src/shifts/shifts.controller.ts'), 'utf8');
  assert.match(c, /const SETUP[^\n]*OWNER[^\n]*ADMIN[^\n]*MANAGER/); assert.match(c, /const REVIEW[^\n]*ACCOUNTANT/); assert.ok(!/STAFF/.test(c.replace(/\/\*\*[\s\S]*?\*\//, '')));
  assert.match(c, /@Post\('roster'\) @Roles\(\.\.\.SETUP\)/); assert.match(c, /@Post\('timesheets\/:id\/approve'\) @Roles\(\.\.\.SETUP\)/); assert.match(c, /@Get\('timesheets'\) @Roles\(\.\.\.REVIEW\)/);
  const s = fs.readFileSync(path.join(root, 'src/shifts/shifts.service.ts'), 'utf8');
  assert.equal((s.match(/runAudited\(/g) || []).length, 8);
});
