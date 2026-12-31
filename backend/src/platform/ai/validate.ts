/**
 * Validation of everything the model asks for. The model is not trusted: every tool input is checked here
 * with the same limits the console's own DTOs enforce, and only the validated copy is stored or executed.
 * Pure functions (no Nest/Prisma imports) so they are unit-tested.
 */
export const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const COMPANY_STATUSES = ['TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export const EDITIONS = ['LITE', 'STANDARD', 'FULL'] as const;
const LICENSE_STATUSES = ['TRIAL', 'ACTIVE', 'CANCELLED'] as const;
export const AUDIT_ACTIONS = [
  'PLATFORM_LOGIN', 'PLATFORM_LOGIN_FAILED', 'PLATFORM_ACCOUNT_LOCKED', 'PLATFORM_ADMIN_CREATED', 'PLATFORM_ADMIN_RESET',
  'TENANT_SUSPENDED', 'TENANT_REACTIVATED', 'TENANT_LICENSE_UPDATED',
  'AI_CHAT', 'AI_PROPOSAL_CREATED', 'AI_PROPOSAL_APPROVED', 'AI_PROPOSAL_REJECTED',
] as const;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Trims, strips control characters and enforces a length range. Returns null when invalid. */
export function cleanText(v: unknown, min: number, max: number): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return s.length >= min && s.length <= max ? s : null;
}

/** Accepts YYYY-MM-DD (read as the end of that day, UTC) or a full ISO 8601 timestamp with a zone. */
export function toIsoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T23:59:59.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? d.toISOString() : null;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function onlyKeys(o: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(o).filter(k => !allowed.includes(k));
  return extra.length ? `Unexpected field: ${extra[0]}` : null;
}
const ID_ERROR = 'tenantId must be a company id from the tools';
function tenantId(o: Record<string, unknown>): string | null {
  return typeof o.tenantId === 'string' && ID_RE.test(o.tenantId) ? o.tenantId : null;
}
function rationale(o: Record<string, unknown>): string | undefined {
  return cleanText(o.rationale, 1, 500) ?? undefined;
}

export type SuspendParams = { tenantId: string; reason: string };
export type ReactivateParams = { tenantId: string; status?: 'ACTIVE' | 'TRIAL' };
export type LicenseFields = { edition?: string; status?: string; trialEndsAt?: string | null; subscriptionEndsAt?: string | null; graceDays?: number; maxUsers?: number | null; maxBranches?: number | null };
export type LicenseParams = { tenantId: string; fields: LicenseFields; note?: string };

export function validateSuspend(input: unknown): Result<{ params: SuspendParams; rationale?: string }> {
  const o = asObject(input); if (!o) return fail('Input must be an object');
  const extra = onlyKeys(o, ['tenantId', 'reason', 'rationale']); if (extra) return fail(extra);
  const id = tenantId(o); if (!id) return fail(ID_ERROR);
  const reason = cleanText(o.reason, 3, 300); if (!reason) return fail('reason must be 3 to 300 characters');
  return { ok: true, value: { params: { tenantId: id, reason }, rationale: rationale(o) } };
}

export function validateReactivate(input: unknown): Result<{ params: ReactivateParams; rationale?: string }> {
  const o = asObject(input); if (!o) return fail('Input must be an object');
  const extra = onlyKeys(o, ['tenantId', 'restoreStatus', 'rationale']); if (extra) return fail(extra);
  const id = tenantId(o); if (!id) return fail(ID_ERROR);
  if (o.restoreStatus !== undefined && o.restoreStatus !== 'ACTIVE' && o.restoreStatus !== 'TRIAL') return fail('restoreStatus must be ACTIVE or TRIAL');
  return { ok: true, value: { params: { tenantId: id, ...(o.restoreStatus ? { status: o.restoreStatus as 'ACTIVE' | 'TRIAL' } : {}) }, rationale: rationale(o) } };
}

export function validateLicense(input: unknown): Result<{ params: LicenseParams; rationale?: string }> {
  const o = asObject(input); if (!o) return fail('Input must be an object');
  const extra = onlyKeys(o, ['tenantId', 'edition', 'status', 'trialEndsAt', 'subscriptionEndsAt', 'graceDays', 'maxUsers', 'maxBranches', 'note', 'rationale']); if (extra) return fail(extra);
  const id = tenantId(o); if (!id) return fail(ID_ERROR);
  const f: LicenseFields = {};
  if (o.edition !== undefined) { if (!(EDITIONS as readonly string[]).includes(o.edition as string)) return fail('edition must be LITE, STANDARD or FULL'); f.edition = o.edition as string; }
  if (o.status !== undefined) { if (!(LICENSE_STATUSES as readonly string[]).includes(o.status as string)) return fail('status must be TRIAL, ACTIVE or CANCELLED (use propose_suspend_company to suspend)'); f.status = o.status as string; }
  for (const k of ['trialEndsAt', 'subscriptionEndsAt'] as const) {
    if (o[k] === undefined) continue;
    if (o[k] === null) { f[k] = null; continue; }
    const d = toIsoDate(o[k]); if (!d) return fail(`${k} must be YYYY-MM-DD, an ISO 8601 timestamp, or null`); f[k] = d;
  }
  if (o.graceDays !== undefined) { if (!isInt(o.graceDays) || o.graceDays < 0 || o.graceDays > 60) return fail('graceDays must be a whole number from 0 to 60'); f.graceDays = o.graceDays; }
  for (const k of ['maxUsers', 'maxBranches'] as const) {
    if (o[k] === undefined) continue;
    if (o[k] === null) { f[k] = null; continue; }
    if (!isInt(o[k]) || (o[k] as number) < 1 || (o[k] as number) > 100000) return fail(`${k} must be a whole number from 1 to 100000, or null for unlimited`);
    f[k] = o[k] as number;
  }
  if (!Object.keys(f).length) return fail('Nothing to change: give at least one licence field');
  let note: string | undefined;
  if (o.note !== undefined) { const n = cleanText(o.note, 1, 300); if (!n) return fail('note must be 1 to 300 characters'); note = n; }
  return { ok: true, value: { params: { tenantId: id, fields: f, ...(note ? { note } : {}) }, rationale: rationale(o) } };
}

/** Plain-language list of licence changes, built by the server from validated values. */
export function describeLicenseChanges(f: LicenseFields): string {
  const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : 'none');
  const parts: string[] = [];
  if (f.edition !== undefined) parts.push(`edition to ${f.edition}`);
  if (f.status !== undefined) parts.push(`status to ${f.status}`);
  if (f.trialEndsAt !== undefined) parts.push(`trial ends ${day(f.trialEndsAt)}`);
  if (f.subscriptionEndsAt !== undefined) parts.push(`subscription ends ${day(f.subscriptionEndsAt)}`);
  if (f.graceDays !== undefined) parts.push(`grace period ${f.graceDays} days`);
  if (f.maxUsers !== undefined) parts.push(`max users ${f.maxUsers ?? 'unlimited'}`);
  if (f.maxBranches !== undefined) parts.push(`max branches ${f.maxBranches ?? 'unlimited'}`);
  return parts.join('; ');
}
