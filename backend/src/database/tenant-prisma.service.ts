import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditContext, AuditSpec, buildAuditData } from '../audit/audit-entry';
import { getRequestContext } from '../common/request-context';
import { PrismaService } from './prisma.service';

/**
 * Runs tenant-owned database work inside one PostgreSQL transaction and sets
 * app.tenant_id transaction-locally for Row-Level Security policies.
 * Always pass tenantId from the verified JWT principal, never request input.
 */
@Injectable()
export class TenantPrismaService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (!tenantId || typeof tenantId !== 'string') {
      throw new Error('A verified tenant ID is required for tenant-scoped database work');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return work(tx);
    });
  }

  /**
   * Like run(), but writes the audit row in the SAME transaction as the business change:
   * either both commit or neither does, and a failing audit insert fails the operation.
   * Use for every state-changing endpoint. The actor must come from the verified principal.
   * `spec` is deliberately LAST: TypeScript must see `work` first to infer the result type that
   * the spec's callbacks (`r => r.id`) receive; with the spec first they fail to compile.
   */
  async runAudited<T>(
    tenantId: string,
    actorUserId: string,
    work: (tx: Prisma.TransactionClient, audit: AuditContext) => Promise<T>,
    spec: AuditSpec<T>,
  ): Promise<T> {
    if (!actorUserId || typeof actorUserId !== 'string') {
      throw new Error('A verified actor user ID is required for audited database work');
    }
    return this.run(tenantId, async (tx) => {
      const audit = new AuditContext();
      const result = await work(tx, audit);
      await tx.auditLog.create({ data: buildAuditData(tenantId, actorUserId, spec, result, audit.get(), getRequestContext()) as Prisma.AuditLogUncheckedCreateInput });
      return result;
    });
  }
}
