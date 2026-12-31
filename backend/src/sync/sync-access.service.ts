import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { UpdateAccessDto } from './dto/access.dto';
import { JOB_CAPS, JOB_ROLES, isJobRole } from './count-access';

/** Owners and admins decide each person's job and the places they work in. This is what stock-count rights are built on. */
@Injectable()
export class SyncAccessService {
  constructor(private readonly db: TenantPrismaService) {}

  async list(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const [members, warehouses] = await Promise.all([
        tx.tenantMembership.findMany({
          where: { tenantId: p.tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
          take: 500,
          select: { userId: true, role: true, jobRole: true, user: { select: { firstName: true, lastName: true, email: true } }, locations: { select: { warehouseId: true } } },
        }),
        tx.warehouse.findMany({ where: { tenantId: p.tenantId, isActive: true }, orderBy: { name: 'asc' }, take: 1000, select: { id: true, code: true, name: true } }),
      ]);
      return {
        jobRoles: JOB_ROLES.map((r) => ({ name: r, can: JOB_CAPS[r] })),
        warehouses,
        members: members.map((m) => ({
          userId: m.userId, name: `${m.user.firstName} ${m.user.lastName}`.trim(), email: m.user.email, role: m.role, jobRole: m.jobRole,
          warehouseIds: m.locations.map((l: { warehouseId: string }) => l.warehouseId),
        })),
      };
    });
  }

  async update(p: TenantPrincipal, userId: string, dto: UpdateAccessDto) {
    const jobRole = dto.jobRole ?? null;
    if (jobRole !== null && !isJobRole(jobRole)) throw new BadRequestException('Unknown job role.');
    return this.db.runAudited(p.tenantId, p.userId, async (tx, audit) => {
      const m = await tx.tenantMembership.findFirst({ where: { tenantId: p.tenantId, userId, isActive: true }, select: { id: true, role: true } });
      if (!m) throw new NotFoundException('Person not found.');
      if (m.role === 'OWNER' && p.role !== 'OWNER') throw new ForbiddenException('Only the owner can change the owner.');
      if (dto.warehouseIds.length) {
        const found = await tx.warehouse.findMany({ where: { tenantId: p.tenantId, id: { in: dto.warehouseIds }, isActive: true }, select: { id: true } });
        if (found.length !== dto.warehouseIds.length) throw new BadRequestException('One of the places does not exist.');
      }
      await tx.tenantMembership.update({ where: { id: m.id }, data: { jobRole } });
      await tx.membershipLocation.deleteMany({ where: { tenantId: p.tenantId, membershipId: m.id } });
      if (dto.warehouseIds.length) await tx.membershipLocation.createMany({ data: dto.warehouseIds.map((warehouseId) => ({ tenantId: p.tenantId, membershipId: m.id, warehouseId })) });
      audit.set({ userId, jobRole, places: dto.warehouseIds.length });
      return { userId, jobRole, warehouseIds: dto.warehouseIds };
    }, { action: 'SYNC_ACCESS_UPDATED', entityType: 'TenantMembership', entityId: () => userId, metadata: (r) => ({ userId: r.userId, jobRole: r.jobRole, places: r.warehouseIds.length }) });
  }
}
