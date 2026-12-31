/**
 * Tenant licensing rules. Pure functions (no Nest/Prisma imports) so they are unit-tested and
 * shared by the tenant API (JwtStrategy, login, refresh, plan limits) and the platform console.
 */
export type LicenseTenant = {
  status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
  trialEndsAt?: Date | null;
  subscriptionEndsAt?: Date | null;
  graceDays?: number | null;
};

export type LicenseState = 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED';

export type LicenseEvaluation = {
  state: LicenseState;
  /** May the tenant's users sign in and use the API right now? */
  allowed: boolean;
  /** End of the paid period / trial, or null when open-ended. */
  endsAt: Date | null;
  /** Last moment of the grace period (endsAt + graceDays), or null when open-ended. */
  graceEndsAt: Date | null;
  message: string;
};

export const DEFAULT_GRACE_DAYS = 7;
export const MAX_GRACE_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export function clampGraceDays(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return DEFAULT_GRACE_DAYS;
  return Math.min(MAX_GRACE_DAYS, Math.max(0, Math.trunc(value)));
}

export function evaluateLicense(tenant: LicenseTenant, now: Date = new Date()): LicenseEvaluation {
  if (tenant.status === 'SUSPENDED') return { state: 'SUSPENDED', allowed: false, endsAt: null, graceEndsAt: null, message: 'This company is suspended. Contact support.' };
  if (tenant.status === 'CANCELLED') return { state: 'CANCELLED', allowed: false, endsAt: null, graceEndsAt: null, message: 'This subscription was cancelled.' };

  const endsAt = (tenant.status === 'TRIAL' ? tenant.trialEndsAt : tenant.subscriptionEndsAt) ?? null;
  // No end date means the platform owner granted open-ended access.
  if (!endsAt) return { state: tenant.status, allowed: true, endsAt: null, graceEndsAt: null, message: '' };

  const graceEndsAt = new Date(endsAt.getTime() + clampGraceDays(tenant.graceDays) * DAY_MS);
  if (now.getTime() <= endsAt.getTime()) return { state: tenant.status, allowed: true, endsAt, graceEndsAt, message: '' };
  if (now.getTime() <= graceEndsAt.getTime()) return { state: 'GRACE', allowed: true, endsAt, graceEndsAt, message: 'The subscription has ended; access continues for a short grace period.' };
  return { state: 'EXPIRED', allowed: false, endsAt, graceEndsAt, message: tenant.status === 'TRIAL' ? 'The free trial has ended. Contact support to subscribe.' : 'The subscription has expired. Contact support to renew.' };
}

/** `max` null/undefined means unlimited. `current` is the count before the new item is added. */
export function isWithinLimit(current: number, max: number | null | undefined): boolean {
  return max === null || max === undefined || current < max;
}
