/** Maintenance rules as plain functions: when service is due, what state a machine is in, and what downtime and cost add up to. */
export const DAY = 86_400_000;
export const DUE_SOON_DAYS = 14;
const utcDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export type Due = { key: 'never' | 'overdue' | 'soon' | 'ok'; days: number | null; nextDueOn: Date | null };
/** Next planned service = last service + interval. Never serviced counts as due now. Overdue from the day after; "soon" within 14 days. */
export function dueState(lastServiceOn: Date | null | undefined, everyDays: number, today: Date): Due {
  if (!lastServiceOn) return { key: 'never', days: null, nextDueOn: null };
  const next = utcDay(lastServiceOn) + everyDays * DAY;
  const days = Math.round((next - utcDay(today)) / DAY);
  return { key: days < 0 ? 'overdue' : days <= DUE_SOON_DAYS ? 'soon' : 'ok', days, nextDueOn: new Date(next) };
}
export const needsService = (d: Due) => d.key !== 'ok';

export type Live = { kind: string; status: string };
/** Servicing if any job is under way; down if a breakdown is waiting; otherwise running. Worked out, never stored, so it cannot disagree with the jobs. */
export function equipmentStatus(live: Live[]): 'RUNNING' | 'DOWN' | 'SERVICING' {
  if (live.some((j) => j.status === 'IN_PROGRESS')) return 'SERVICING';
  if (live.some((j) => j.kind === 'BREAKDOWN' && j.status === 'OPEN')) return 'DOWN';
  return 'RUNNING';
}

/** Which equipment should get a planned service now: in use, due or overdue or never serviced, and no planned service already open. */
export function dueForPlanning<T extends { id: string; isActive: boolean; lastServiceOn: Date | null; everyDays: number }>(equipment: T[], live: Array<{ equipmentId: string; kind: string }>, today: Date): T[] {
  const busy = new Set(live.filter((j) => j.kind === 'PLANNED').map((j) => j.equipmentId));
  return equipment.filter((e) => e.isActive && !busy.has(e.id) && needsService(dueState(e.lastServiceOn, e.everyDays, today)));
}

export interface Job { kind: string; status: string; openedAt: Date; doneAt?: Date | null; cost: unknown }
const num = (v: unknown) => Number(String(v ?? 0));
const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;
/** Spend and downtime from finished jobs. Downtime is the time from a breakdown being reported to its repair being finished. */
export function jobStats(jobs: Job[]) {
  const done = jobs.filter((j) => j.status === 'DONE');
  const breakdowns = done.filter((j) => j.kind === 'BREAKDOWN');
  const hours = breakdowns.reduce((s, j) => s + Math.max(0, ((j.doneAt as Date).getTime() - j.openedAt.getTime()) / 3_600_000), 0);
  return { jobs: done.length, planned: done.length - breakdowns.length, breakdowns: breakdowns.length, downtimeHours: round(hours, 1), meanHoursToRepair: breakdowns.length ? round(hours / breakdowns.length, 1) : null, cost: round(done.reduce((s, j) => s + num(j.cost), 0), 2) };
}
