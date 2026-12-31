/** Sales pipeline rules as plain functions: how likely each stage is to close, what counts as a duplicate, and what has gone quiet. */
export const STAGES = ['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST'] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: Stage[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL'];
export const PROBABILITY: Record<Stage, number> = { NEW: 10, CONTACTED: 25, QUALIFIED: 50, PROPOSAL: 75, WON: 100, LOST: 0 };
export const STALE_DAYS = 30;
const DAY = 86_400_000;

/** Phone numbers written differently (+1 555 0100, 0155-50100) match on their last 9 digits. Fewer than 7 digits is not enough to compare. */
export function phoneKey(phone?: string | null): string | null {
  const d = (phone ?? '').replace(/\D/g, '');
  return d.length < 7 ? null : d.slice(-9);
}
export const nameKey = (s?: string | null) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const emailKey = (s?: string | null) => { const e = (s ?? '').trim().toLowerCase(); return e || null; };

export interface Party { id: string; name: string; company?: string | null; email?: string | null; phone?: string | null }
/** The people already on file who look like this one: same email, same phone, or the same name (and company, when both give one). */
export function findDuplicates<T extends Party>(candidate: Party, others: T[]): Array<{ row: T; why: string }> {
  const e = emailKey(candidate.email), p = phoneKey(candidate.phone), n = nameKey(candidate.name), c = nameKey(candidate.company);
  const out: Array<{ row: T; why: string }> = [];
  for (const o of others) {
    if (o.id === candidate.id) continue;
    if (e && emailKey(o.email) === e) out.push({ row: o, why: 'same email' });
    else if (p && phoneKey(o.phone) === p) out.push({ row: o, why: 'same phone' });
    else if (n && nameKey(o.name) === n && (!c || !nameKey(o.company) || nameKey(o.company) === c)) out.push({ row: o, why: 'same name' });
  }
  return out;
}

/** A lead moves between open stages freely; it is won only by converting, lost only with a reason, and a lost lead can be reopened. */
export function checkMove(from: Stage, to: Stage, lostReason?: string | null): string | null {
  if (from === 'WON') return 'A lead that became a customer cannot change stage';
  if (to === 'WON') return 'A lead is won by converting it to a customer';
  if (from === to) return 'The lead is already at that stage';
  if (to === 'LOST' && !(lostReason ?? '').trim()) return 'Say why the lead was lost';
  if (to !== 'LOST' && lostReason) return 'A reason is only for a lost lead';
  return null;
}

export interface PipeLead { stage: Stage; value: unknown; updatedAt: Date; nextAt?: Date | null }
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(String(v)));
export function pipelineSummary(leads: PipeLead[]) {
  const rows = STAGES.map((stage) => {
    const l = leads.filter((x) => x.stage === stage);
    const value = l.reduce((s, x) => s + n(x.value), 0);
    return { stage, probability: PROBABILITY[stage], count: l.length, value, weighted: Math.round(value * PROBABILITY[stage]) / 100 };
  });
  const open = rows.filter((r) => (OPEN_STAGES as string[]).includes(r.stage));
  const won = rows.find((r) => r.stage === 'WON')!, lost = rows.find((r) => r.stage === 'LOST')!;
  return { stages: rows, openCount: open.reduce((s, r) => s + r.count, 0), openValue: open.reduce((s, r) => s + r.value, 0), forecast: Math.round(open.reduce((s, r) => s + r.weighted, 0) * 100) / 100,
    winRate: won.count + lost.count ? Math.round((won.count / (won.count + lost.count)) * 1000) / 10 : null };
}

/** An open lead with no change for 30 days, or whose follow-up date has passed. */
export function leadWatch(l: PipeLead, now: number): 'stale' | 'follow-up due' | null {
  if (!(OPEN_STAGES as string[]).includes(l.stage)) return null;
  if (l.nextAt && l.nextAt.getTime() < now) return 'follow-up due';
  return now - l.updatedAt.getTime() > STALE_DAYS * DAY ? 'stale' : null;
}
export const isOverdue = (t: { status: string; dueAt?: Date | null }, now: number) => t.status === 'OPEN' && !!t.dueAt && t.dueAt.getTime() < now;
