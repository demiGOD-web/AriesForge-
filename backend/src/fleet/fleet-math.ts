/** Fleet rules as plain functions: when a vehicle's papers are due, and what fuel entries say about distance, economy and cost. */
export const DAY = 86_400_000;
export const SOON_DAYS = 30;

export type Due = { key: 'none' | 'ok' | 'soon' | 'overdue'; days: number | null };
/** Where a date (YYYY-MM-DD or a Date) stands: overdue the day after it, "soon" within 30 days, none when not recorded. */
export function dueState(on: Date | string | null | undefined, today: Date): Due {
  if (!on) return { key: 'none', days: null };
  const d = typeof on === 'string' ? Date.parse(on.slice(0, 10) + 'T00:00:00Z') : Date.UTC(on.getUTCFullYear(), on.getUTCMonth(), on.getUTCDate());
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const days = Math.round((d - t) / DAY);
  return { key: days < 0 ? 'overdue' : days <= SOON_DAYS ? 'soon' : 'ok', days };
}
/** A vehicle may go out unless its licence or insurance has run out. Papers with no date recorded are flagged, not blocking. */
export function mayDispatch(v: { isActive: boolean; licenceExpiresOn?: Date | null; insuranceExpiresOn?: Date | null }, today: Date): string | null {
  if (!v.isActive) return 'That vehicle is not in use';
  if (dueState(v.licenceExpiresOn, today).key === 'overdue') return 'The vehicle licence has expired';
  if (dueState(v.insuranceExpiresOn, today).key === 'overdue') return 'The vehicle insurance has expired';
  return null;
}

export interface Fill { loggedOn: Date; litres: number; cost: number; odometer: number }
/**
 * Distance is last odometer minus first. Fuel and cost exclude the first fill-up, because that tank was bought before the distance began.
 * Needs two fills to say anything.
 */
export function fuelStats(fills: Fill[]) {
  const f = fills.slice().sort((a, b) => a.loggedOn.getTime() - b.loggedOn.getTime() || a.odometer - b.odometer);
  if (f.length < 2) return { fills: f.length, km: 0, litres: f.reduce((s, x) => s + x.litres, 0), cost: f.reduce((s, x) => s + x.cost, 0), kmPerLitre: null as number | null, costPerKm: null as number | null };
  const km = f[f.length - 1].odometer - f[0].odometer;
  const litres = f.slice(1).reduce((s, x) => s + x.litres, 0), cost = f.slice(1).reduce((s, x) => s + x.cost, 0);
  return { fills: f.length, km, litres: round(f.reduce((s, x) => s + x.litres, 0), 3), cost: round(f.reduce((s, x) => s + x.cost, 0), 2),
    kmPerLitre: km > 0 && litres > 0 ? round(km / litres, 2) : null, costPerKm: km > 0 ? round(cost / km, 4) : null };
}
const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Stop success: delivered stops over decided stops. */
export function stopSuccess(stops: Array<{ status: string }>) {
  const delivered = stops.filter((s) => s.status === 'DELIVERED').length, failed = stops.filter((s) => s.status === 'FAILED').length;
  return { delivered, failed, rate: delivered + failed ? round((delivered / (delivered + failed)) * 100, 1) : null };
}
/** A plate is stored upper case without spaces, so "ab 123" and "AB123" are the same vehicle. */
export const normalisePlate = (p: string) => p.replace(/\s+/g, '').toUpperCase();

/** What a delivery may do next, for the buttons on a screen. */
export function nextActions(status: string, hasVehicle: boolean, hasDriver: boolean): string[] {
  switch (status) {
    case 'PLANNED': return ['assign', 'ready', ...(hasVehicle && hasDriver ? ['dispatch'] : []), 'cancel'];
    case 'READY': return ['assign', ...(hasVehicle && hasDriver ? ['dispatch'] : []), 'cancel'];
    case 'OUT': return ['decide-stops', 'cancel'];
    default: return [];
  }
}
