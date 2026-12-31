/** Pure rules for rosters and attendance. The database repeats the important ones. */
export const DAY_MINUTES = 1440;
export const WORKED = ['PRESENT', 'LATE'];

export interface ShiftLike { shiftDate: Date; startMinute: number; durationMinutes: number }
export interface AttendanceLike extends ShiftLike { attendance: string; lateMinutes: number; overtimeMinutes: number }

/** Minutes since 1 January 2000 at the start of the shift, so shifts past midnight compare correctly. */
export function startAbs(s: ShiftLike): number { return Math.floor(s.shiftDate.getTime() / 60000) - Math.floor(Date.UTC(2000, 0, 1) / 60000) + s.startMinute; }
export function endAbs(s: ShiftLike): number { return startAbs(s) + s.durationMinutes; }
/** Two shifts clash when one starts before the other ends. A shift that starts as another ends does not clash. */
export function overlaps(a: ShiftLike, b: ShiftLike): boolean { return startAbs(a) < endAbs(b) && startAbs(b) < endAbs(a); }

export function hhmm(minute: number): string {
  const m = ((minute % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/** Minutes a person actually worked on a shift: the shift less the time they were late, plus overtime. Nothing if they did not come in. */
export function minutesWorked(s: AttendanceLike): number {
  return WORKED.includes(s.attendance) ? s.durationMinutes - s.lateMinutes + s.overtimeMinutes : 0;
}

export function totals(shifts: AttendanceLike[]) {
  const t = { shifts: shifts.length, daysWorked: 0, late: 0, absent: 0, leave: 0, overtimeMinutes: 0, workedMinutes: 0 };
  for (const s of shifts) {
    if (WORKED.includes(s.attendance)) t.daysWorked++;
    if (s.attendance === 'LATE') t.late++;
    if (s.attendance === 'ABSENT') t.absent++;
    if (s.attendance === 'ON_LEAVE') t.leave++;
    t.overtimeMinutes += s.overtimeMinutes;
    t.workedMinutes += minutesWorked(s);
  }
  return t;
}

/** Share of marked shifts the person came to, as a whole percent. Leave and shifts not yet marked are left out. Empty if there is nothing to measure. */
export function attendanceRate(shifts: AttendanceLike[]): number | null {
  const counted = shifts.filter((s) => s.attendance !== 'SCHEDULED' && s.attendance !== 'ON_LEAVE');
  if (!counted.length) return null;
  return Math.round((counted.filter((s) => WORKED.includes(s.attendance)).length / counted.length) * 100);
}
