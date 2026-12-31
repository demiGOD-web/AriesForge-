/**
 * Food-safety rules as plain sums. No database, no clock (the caller passes "now"). Numbers are ordinary numbers:
 * readings and limits are small, and the database recomputes every pass or fail from the stored decimals.
 */
export const DAY = 86_400_000;
export type Limits = { min: number | null; max: number | null };

/** True when the reading is inside the limits (the limits themselves are inside). Null when it cannot be judged. */
export function withinLimits(value: number | null | undefined, l: Limits): boolean | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (l.min !== null && value < l.min) return false;
  if (l.max !== null && value > l.max) return false;
  return true;
}

export type Frequency = 'PER_BATCH' | 'PER_SHIFT' | 'HOURLY' | 'DAILY' | 'PER_DELIVERY' | 'WEEKLY' | 'MONTHLY';
/** How many checks a control point should have produced in a window. Null for "every batch": it depends on production. */
export function requiredChecks(freq: Frequency, days: number): number | null {
  const perDay: Record<Frequency, number | null> = { PER_BATCH: null, PER_SHIFT: 3, HOURLY: 8, DAILY: 1, PER_DELIVERY: 1, WEEKLY: 1 / 7, MONTHLY: 1 / 30 };
  const p = perDay[freq];
  return p === null ? null : Math.max(1, Math.round(p * days));
}

export type CcpStatus = { key: 'unverified' | 'low' | 'ok' | 'retired'; required: number | null; done: number; fails: number; unverified: number; pct: number | null };
export function ccpStatus(c: { isActive: boolean; frequency: Frequency }, checks: Array<{ result: 'PASS' | 'FAIL'; verifiedAt: Date | null }>, days = 30): CcpStatus {
  const required = requiredChecks(c.frequency, days);
  const fails = checks.filter((x) => x.result === 'FAIL').length;
  const unverified = checks.filter((x) => x.result === 'FAIL' && !x.verifiedAt).length;
  const pct = required ? Math.min(100, Math.round((checks.length / required) * 100)) : null;
  const key = !c.isActive ? 'retired' : unverified ? 'unverified' : pct !== null && pct < 80 ? 'low' : 'ok';
  return { key, required, done: checks.length, fails, unverified, pct };
}

/** How long after a reading the next one is overdue. */
export function overdueAfterMs(freq: Frequency): number {
  const H = 3_600_000;
  return freq === 'HOURLY' ? 2 * H : freq === 'PER_SHIFT' ? 12 * H : freq === 'WEEKLY' ? 8 * DAY : freq === 'MONTHLY' ? 32 * DAY : 26 * H;
}
export type UnitStatus = { key: 'none' | 'excursion' | 'overdue' | 'ok'; lastAt: Date | null };
export function unitStatus(freq: Frequency, last: { loggedAt: Date; result: 'IN_RANGE' | 'EXCURSION'; resolvedAt: Date | null } | null, now: number): UnitStatus {
  if (!last) return { key: 'none', lastAt: null };
  if (last.result === 'EXCURSION' && !last.resolvedAt) return { key: 'excursion', lastAt: last.loggedAt };
  if (now - last.loggedAt.getTime() > overdueAfterMs(freq)) return { key: 'overdue', lastAt: last.loggedAt };
  return { key: 'ok', lastAt: last.loggedAt };
}

export type InstrumentState = { key: 'retired' | 'out-of-service' | 'never' | 'overdue' | 'due' | 'ok'; dueAt: Date | null; usable: boolean };
/** An instrument may be used for a check only while it is in calibration (or within 14 days of being due). */
export function instrumentState(i: { status: 'ACTIVE' | 'OUT_OF_SERVICE' | 'RETIRED'; intervalDays: number }, lastPassAt: Date | null, now: number): InstrumentState {
  if (i.status === 'RETIRED') return { key: 'retired', dueAt: null, usable: false };
  if (i.status === 'OUT_OF_SERVICE') return { key: 'out-of-service', dueAt: null, usable: false };
  if (!lastPassAt) return { key: 'never', dueAt: null, usable: false };
  const due = lastPassAt.getTime() + i.intervalDays * DAY;
  if (due < now) return { key: 'overdue', dueAt: new Date(due), usable: false };
  return { key: due - now < 14 * DAY ? 'due' : 'ok', dueAt: new Date(due), usable: true };
}

export type Spec = { declaredNetWeight: number; toleranceType: 'ABS' | 'PCT'; toleranceValue: number; sampleSize: number; acceptNumber: number; unit: string };
const r2 = (n: number) => Math.round(n * 100) / 100;
export function specLimits(s: Spec) {
  const w = s.declaredNetWeight, t = s.toleranceValue;
  const lo = s.toleranceType === 'ABS' ? w - t : w * (1 - t / 100);
  const hi = s.toleranceType === 'ABS' ? w + t : w * (1 + t / 100);
  return { target: w, lower: r2(lo), upper: r2(hi), unit: s.unit };
}
/** A weight check: the sample passes when no more than the accepted number of units are outside the limits. */
export function evaluateSample(s: Spec, weights: number[]) {
  const lim = specLimits(s);
  const vals = weights.filter((v) => Number.isFinite(v));
  if (!vals.length) return null;
  const defects = vals.filter((v) => v < lim.lower || v > lim.upper).length;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { n: vals.length, mean: r2(mean), min: r2(Math.min(...vals)), max: r2(Math.max(...vals)), defects, accept: s.acceptNumber, pass: defects <= s.acceptNumber, sampleOk: vals.length >= s.sampleSize, devPct: lim.target ? r2(((mean - lim.target) / lim.target) * 100) : null, limits: lim };
}
