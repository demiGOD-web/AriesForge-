import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { SessionActionDto } from './dto/tenant-actions.dto';
import { PlatformAuditService } from './platform-audit.service';

/**
 * Operator actions on people and sessions of one company. It never reads or changes business data and never
 * selects a password hash: only names, emails, roles and the lock state. Every change writes a platform audit row
 * in the same transaction.
 */
@Injectable()
export class PlatformSecurityService {
  constructor(private readonly db: PlatformPrismaService, private readonly audit: PlatformAuditService) {}

  async users(tenantId: string) {
    const tenant = await this.db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new NotFoundException('Company not found');
    const rows = await this.db.tenantMembership.findMany({
      where: { tenantId }, take: 500, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      select: { userId: true, role: true, jobRole: true, isActive: true, lockedAt: true, lockedReason: true, createdAt: true, user: { select: { email: true, firstName: true, lastName: true } } },
    });
    return rows.map(r => ({ userId: r.userId, email: r.user.email, name: `${r.user.firstName} ${r.user.lastName}`.trim(), role: r.role, jobRole: r.jobRole, active: r.isActive, locked: !!r.lockedAt, lockedAt: r.lockedAt, lockedReason: r.lockedReason, createdAt: r.createdAt }));
  }

  /** Ends every session of the company. People can sign in again straight away. */
  async signOutCompany(adminId: string, tenantId: string, dto: SessionActionDto) {
    return this.db.$transaction(async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true, deletedAt: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      const now = new Date();
      await tx.tenant.update({ where: { id: tenantId }, data: { sessionsRevokedAt: now } });
      const revoked = await tx.refreshToken.updateMany({ where: { tenantId, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.record(tx, { adminId, action: 'TENANT_SESSIONS_REVOKED', targetTenantId: tenantId, metadata: { reason: dto.reason.trim(), refreshTokensRevoked: revoked.count } });
      return { ok: true, signedOutAt: now, refreshTokensRevoked: revoked.count };
    });
  }

  /** Ends the sessions of one person in this company. */
  async signOutUser(adminId: string, tenantId: string, userId: string, dto: SessionActionDto) {
    return this.db.$transaction(async tx => {
      const m = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { userId: true } });
      if (!m) throw new NotFoundException('Company membership not found');
      const now = new Date();
      await tx.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId } }, data: { sessionsRevokedAt: now } });
      const revoked = await tx.refreshToken.updateMany({ where: { tenantId, userId, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.record(tx, { adminId, action: 'USER_SESSIONS_REVOKED', targetTenantId: tenantId, metadata: { userId, reason: dto.reason.trim(), refreshTokensRevoked: revoked.count } });
      return { ok: true, signedOutAt: now, refreshTokensRevoked: revoked.count };
    });
  }

  /** Blocks one person in this company (stolen password, leaver). Company admins cannot undo it. */
  async lockUser(adminId: string, tenantId: string, userId: string, dto: SessionActionDto) {
    return this.db.$transaction(async tx => {
      const m = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { isActive: true, lockedAt: true, role: true } });
      if (!m) throw new NotFoundException('Company membership not found');
      if (m.lockedAt) throw new ConflictException('This person is already locked');
      if (!m.isActive) throw new ConflictException('This person is already switched off by the company');
      const now = new Date();
      await tx.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId } }, data: { isActive: false, lockedAt: now, lockedReason: dto.reason.trim(), sessionsRevokedAt: now } });
      const revoked = await tx.refreshToken.updateMany({ where: { tenantId, userId, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.record(tx, { adminId, action: 'USER_LOCKED', targetTenantId: tenantId, metadata: { userId, role: m.role, reason: dto.reason.trim(), refreshTokensRevoked: revoked.count } });
      return { ok: true, lockedAt: now };
    });
  }

  /** Only a lock set from the console can be removed here; a person the company switched off stays off. */
  async unlockUser(adminId: string, tenantId: string, userId: string, dto: SessionActionDto) {
    return this.db.$transaction(async tx => {
      const m = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { lockedAt: true } });
      if (!m) throw new NotFoundException('Company membership not found');
      if (!m.lockedAt) throw new ConflictException('This person is not locked from the console');
      await tx.tenantMembership.update({ where: { tenantId_userId: { tenantId, userId } }, data: { isActive: true, lockedAt: null, lockedReason: null } });
      await this.audit.record(tx, { adminId, action: 'USER_UNLOCKED', targetTenantId: tenantId, metadata: { userId, reason: dto.reason.trim() } });
      return { ok: true };
    });
  }
}
