import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';

@Injectable()
export class AuditService {
  constructor(private readonly db: TenantPrismaService) {}

  list(tenantId: string, take = 100) {
    const limit = Math.min(Math.max(Number(take) || 100, 1), 250);
    return this.db.run(tenantId, tx => tx.auditLog.findMany({
      where: { tenantId }, orderBy: { createdAt: 'desc' }, take: limit,
    }));
  }
}
