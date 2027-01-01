import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { BCRYPT_COST } from '../common/security/password';
import { isWithinLimit } from '../common/license/license';
import { CreateUserDto } from './dto/create-user.dto';

@Injectable()
export class UsersService {
  constructor(private readonly tenantDb: TenantPrismaService) {}

  list(tenantId: string) {
    return this.tenantDb.run(tenantId, tx => tx.tenantMembership.findMany({
      where: { tenantId }, include: { user: { select: { id: true, email: true, firstName: true, lastName: true, isActive: true, createdAt: true } } }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }], take: 500,
    }));
  }

  async create(tenantId: string, actorId: string, actorRole: UserRole, dto: CreateUserDto) {
    if (dto.role === UserRole.OWNER) throw new ForbiddenException('OWNER membership cannot be assigned through this endpoint');
    if (dto.role === UserRole.ADMIN && actorRole !== UserRole.OWNER) throw new ForbiddenException('Only the owner can create another administrator');
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(dto.initialPassword, BCRYPT_COST);
    return this.tenantDb.runAudited(tenantId, actorId, async tx => {
      const plan = await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } });
      if (!isWithinLimit(await tx.tenantMembership.count({ where: { tenantId, isActive: true } }), plan?.maxUsers)) {
        throw new ForbiddenException('Your plan\'s user limit has been reached. Contact support to upgrade.');
      }
      const existing = await tx.user.findUnique({ where: { email } });
      if (existing) {
        const membership = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: existing.id } } });
        if (membership) throw new ConflictException('This user is already a member of the company');
        throw new ConflictException('This email already has an account; cross-tenant invitations require the invitation workflow');
      }
      const user = await tx.user.create({ data: { email, firstName: dto.firstName.trim(), lastName: dto.lastName.trim(), passwordHash } });
      const membership = await tx.tenantMembership.create({ data: { tenantId, userId: user.id, role: dto.role } });
      return { ...membership, user: { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, isActive: user.isActive } };
    }, { action: 'USER_CREATED', entityType: 'User', entityId: r => r.userId, metadata: r => ({ role: r.role }) });
  }

  async updateRole(tenantId: string, targetUserId: string, actorId: string, actorRole: UserRole, role: UserRole) {
    if (role === UserRole.OWNER) throw new ForbiddenException('Transfer ownership through the dedicated ownership-transfer workflow');
    return this.tenantDb.runAudited(tenantId, actorId, async (tx, audit) => {
      const target = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: targetUserId } } });
      if (!target) throw new NotFoundException('Company membership not found');
      if (target.role === UserRole.OWNER) throw new ForbiddenException('The owner role cannot be changed here');
      if (target.role === UserRole.ADMIN && actorRole !== UserRole.OWNER) throw new ForbiddenException('Only the owner can change an administrator membership');
      if (role === UserRole.ADMIN && actorRole !== UserRole.OWNER) throw new ForbiddenException('Only the owner can promote a member to administrator');
      audit.set({ from: target.role });
      return tx.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId: targetUserId } }, data: { role } });
    }, { action: 'USER_ROLE_CHANGED', entityType: 'User', entityId: r => r.userId, metadata: r => ({ to: r.role }) });
  }

  async reactivate(tenantId: string, targetUserId: string, actorId: string, actorRole: UserRole) {
    return this.tenantDb.runAudited(tenantId, actorId, async tx => {
      const key = { tenantId_userId: { tenantId, userId: targetUserId } };
      const target = await tx.tenantMembership.findUnique({ where: key });
      if (!target) throw new NotFoundException('Company membership not found');
      if (target.role === UserRole.OWNER) throw new ForbiddenException('The owner membership cannot be changed here');
      if (target.role === UserRole.ADMIN && actorRole !== UserRole.OWNER) throw new ForbiddenException('Only the owner can reactivate an administrator');
      if (target.isActive) throw new ConflictException('This user is already active');
      const plan = await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } });
      if (!isWithinLimit(await tx.tenantMembership.count({ where: { tenantId, isActive: true } }), plan?.maxUsers)) {
        throw new ForbiddenException('Your plan\'s user limit has been reached. Contact support to upgrade.');
      }
      return tx.tenantMembership.update({ where: key, data: { isActive: true } });
    }, { action: 'USER_REACTIVATED', entityType: 'User', entityId: r => r.userId, metadata: r => ({ role: r.role }) });
  }

  async deactivate(tenantId: string, targetUserId: string, actorId: string, actorRole: UserRole) {
    if (targetUserId === actorId) throw new UnprocessableEntityException('You cannot deactivate your own membership');
    return this.tenantDb.runAudited(tenantId, actorId, async tx => {
      const target = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: targetUserId } } });
      if (!target) throw new NotFoundException('Company membership not found');
      if (target.role === UserRole.OWNER) throw new ForbiddenException('Transfer ownership before deactivating the owner');
      if (target.role === UserRole.ADMIN && actorRole !== UserRole.OWNER) throw new ForbiddenException('Only the owner can deactivate an administrator');
      return tx.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId: targetUserId } }, data: { isActive: false } });
    }, { action: 'USER_DEACTIVATED', entityType: 'User', entityId: r => r.userId, metadata: r => ({ role: r.role }) });
  }
}
