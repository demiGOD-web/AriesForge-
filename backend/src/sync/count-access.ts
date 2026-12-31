/**
 * Who may do what with stock counts. One small table, easy to review.
 * The 15 job roles are the ones the web app and the desktop app already use.
 *
 *   COUNT     send counts for the places they work in (this is open to every signed-in member; it is listed for clarity)
 *   REVIEW    see the counts waiting for a decision
 *   APPROVE   approve, send back or reject counts for the places they are assigned to
 *   FINANCE   approve in any place (a second sign-off for big differences is added with the tolerance limits)
 *   AUDIT     read-only: see everything, change nothing, can never approve
 *   SETTINGS  change who has which job and place
 */
export const JOB_ROLES = [
  'Admin', 'Finance Officer', 'Procurement Officer', 'Bakery Manager', 'Outlet Manager', 'Warehouse Manager', 'Supervisor',
  'Quality Control', 'Quality Assurance', 'Auditor', 'Logistics Manager', 'HR Manager', 'Baker', 'Till Operator', 'Delivery Runner',
] as const;
export type JobRole = (typeof JOB_ROLES)[number];
export type CountCap = 'COUNT' | 'REVIEW' | 'APPROVE' | 'FINANCE' | 'AUDIT' | 'SETTINGS';

const ALL: CountCap[] = ['COUNT', 'REVIEW', 'APPROVE', 'FINANCE', 'SETTINGS'];

export const JOB_CAPS: Record<JobRole, CountCap[]> = {
  'Admin': ALL,
  'Finance Officer': ['REVIEW', 'FINANCE'],
  'Procurement Officer': ['REVIEW'],
  'Bakery Manager': ['COUNT', 'REVIEW', 'APPROVE'],
  'Outlet Manager': ['COUNT', 'REVIEW', 'APPROVE'],
  'Warehouse Manager': ['COUNT', 'REVIEW', 'APPROVE'],
  'Logistics Manager': ['COUNT', 'REVIEW', 'APPROVE'],
  'Supervisor': ['COUNT', 'REVIEW'],
  'Quality Control': ['COUNT', 'REVIEW'],
  'Quality Assurance': ['COUNT', 'REVIEW'],
  'Auditor': ['AUDIT'],
  'HR Manager': [],
  'Baker': ['COUNT'],
  'Till Operator': ['COUNT'],
  'Delivery Runner': ['COUNT'],
};

/** These jobs see every place. Everyone else is limited to the places they are assigned to. */
export const ALL_PLACES: JobRole[] = ['Admin', 'Finance Officer', 'Auditor'];

export function isJobRole(v: unknown): v is JobRole {
  return typeof v === 'string' && (JOB_ROLES as readonly string[]).includes(v);
}

export interface CountAccess {
  caps: Set<CountCap>;
  allPlaces: boolean;
  /** Warehouse ids the person is assigned to (ignored when allPlaces). */
  places: Set<string>;
  jobRole: JobRole | null;
}

/**
 * Work out a person's rights. The company owner always has full rights (a business with a single owner must be able to run it).
 * Others use their job role; when none is set, an ADMIN or ACCOUNTANT account is treated as the matching job, and everything
 * else gets no review rights (fail closed). Auditors never get approve rights, whatever else is set.
 */
export function accessFor(coarse: string, jobRole: unknown, placeIds: Iterable<string>): CountAccess {
  const places = new Set(placeIds);
  if (coarse === 'OWNER') return { caps: new Set<CountCap>(ALL), allPlaces: true, places, jobRole: 'Admin' };
  let job: JobRole | null = isJobRole(jobRole) ? jobRole : null;
  if (!job && coarse === 'ADMIN') job = 'Admin';
  if (!job && coarse === 'ACCOUNTANT') job = 'Finance Officer';
  if (!job) return { caps: new Set<CountCap>(), allPlaces: false, places, jobRole: null };
  const caps = new Set<CountCap>(JOB_CAPS[job]);
  if (caps.has('AUDIT')) { caps.delete('APPROVE'); caps.delete('FINANCE'); caps.delete('SETTINGS'); }
  return { caps, allPlaces: ALL_PLACES.includes(job), places, jobRole: job };
}

export const canSee = (a: CountAccess) => ['REVIEW', 'APPROVE', 'FINANCE', 'AUDIT'].some((c) => a.caps.has(c as CountCap));
export const canDecide = (a: CountAccess) => a.caps.has('APPROVE') || a.caps.has('FINANCE');
export const placeAllowed = (a: CountAccess, warehouseId: string | null) =>
  a.allPlaces || (warehouseId !== null && a.places.has(warehouseId));
