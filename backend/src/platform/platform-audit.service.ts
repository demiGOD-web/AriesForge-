import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getRequestContext } from '../common/request-context';

export type PlatformAuditEntry = {
  adminId?: string | null;
  action: string;
  targetTenantId?: string | null;
  /** Never put passwords, TOTP codes, tokens or free-text PII here. */
  metadata?: Record<string, unknown>;
};

@Injectable()
export class PlatformAuditService {
  /** Pass a transaction client so the audit row commits or rolls back with the change it describes. */
  async record(client: Prisma.TransactionClient, entry: PlatformAuditEntry): Promise<void> {
    const ctx = getRequestContext();
    await client.platformAuditLog.create({ data: {
      adminId: entry.adminId ?? null,
      action: entry.action,
      targetTenantId: entry.targetTenantId ?? null,
      ...(entry.metadata && Object.keys(entry.metadata).length ? { metadata: entry.metadata as Prisma.InputJsonValue } : {}),
      ipAddress: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
    } });
  }
}
