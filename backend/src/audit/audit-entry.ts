/** What a mutating operation records. Pure types/helpers so they can be unit-tested without Prisma. */
export type AuditSpec<T> = {
  /** A function lets one operation log different actions by outcome (e.g. approve vs. expired). */
  action: string | ((result: T) => string);
  entityType: string;
  entityId?: (result: T) => string | null | undefined;
  /** Extra facts derived from the result. Never put secrets or free-text PII here. */
  metadata?: (result: T) => Record<string, unknown> | undefined;
};

/** Lets the work callback hand facts it only knows mid-way (e.g. the previous role) to the audit row. */
export class AuditContext {
  private readonly data: Record<string, unknown> = {};
  set(extra: Record<string, unknown>): void { Object.assign(this.data, extra); }
  get(): Record<string, unknown> { return this.data; }
}

export function buildAuditData<T>(
  tenantId: string,
  actorUserId: string,
  spec: AuditSpec<T>,
  result: T,
  extra: Record<string, unknown>,
  request?: { ip?: string; userAgent?: string },
) {
  const metadata = { ...extra, ...(spec.metadata?.(result) ?? {}) };
  return {
    tenantId,
    actorUserId,
    action: typeof spec.action === 'function' ? spec.action(result) : spec.action,
    entityType: spec.entityType,
    entityId: spec.entityId?.(result) ?? null,
    ...(Object.keys(metadata).length ? { metadata } : {}),
    ipAddress: request?.ip ?? null,
    userAgent: request?.userAgent ?? null,
  };
}
