import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { UpdatePolicyDto } from './dto/policy.dto';

/** The review limits for stock counts (set by owner and admin accounts). */
@Injectable()
export class SyncPolicyService {
  constructor(private readonly db: TenantPrismaService) {}

  async get(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const row = await tx.countPolicy.findUnique({ where: { tenantId: p.tenantId }, select: { smallLimit: true, financeLimit: true } });
      return { smallLimit: Number(row?.smallLimit ?? 0), financeLimit: Number(row?.financeLimit ?? 0) };
    });
  }

  async set(p: TenantPrincipal, dto: UpdatePolicyDto) {
    if (dto.financeLimit > 0 && dto.smallLimit > dto.financeLimit) throw new BadRequestException('The small limit cannot be above the finance limit.');
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      await tx.countPolicy.upsert({
        where: { tenantId: p.tenantId },
        create: { tenantId: p.tenantId, smallLimit: dto.smallLimit, financeLimit: dto.financeLimit, updatedBy: p.userId },
        update: { smallLimit: dto.smallLimit, financeLimit: dto.financeLimit, updatedBy: p.userId },
      });
      return { smallLimit: dto.smallLimit, financeLimit: dto.financeLimit };
    }, { action: 'SYNC_COUNT_POLICY_UPDATED', entityType: 'CountPolicy', entityId: () => p.tenantId, metadata: (r) => ({ smallLimit: r.smallLimit, financeLimit: r.financeLimit }) });
  }
}
