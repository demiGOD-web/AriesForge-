import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { evaluateLicense } from '../common/license/license';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { DeleteTenantDto, ListAuditDto, ListTenantsDto, ReactivateTenantDto, SuspendTenantDto, UpdateLicenseDto, UpdateTenantAssistantDto } from './dto/tenant-actions.dto';
import { PlatformAuditService } from './platform-audit.service';

const LICENSE_SELECT = {
  id: true, name: true, slug: true, status: true, edition: true, baseCurrencyCode: true,
  trialEndsAt: true, subscriptionEndsAt: true, graceDays: true, maxUsers: true, maxBranches: true,
  suspendedAt: true, suspendedReason: true, deletedAt: true, deletedReason: true, createdAt: true, assistantEnabled: true, assistantOwnerEnabled: true, assistantMonthlyMessages: true,
} satisfies Prisma.TenantSelect;

type TenantRow = Prisma.TenantGetPayload<{ select: typeof LICENSE_SELECT }>;
const withLicense = <T extends TenantRow>(t: T) => ({ ...t, license: evaluateLicense(t) });
const EXPIRING_DAYS = 14;

@Injectable()
export class PlatformTenantsService {
  constructor(private readonly db: PlatformPrismaService, private readonly audit: PlatformAuditService) {}

  async list(dto: ListTenantsDto) {
    const take = Math.min(100, Math.max(1, dto.take ?? 25));
    const where: Prisma.TenantWhereInput = {
      // Deleted companies are hidden unless asked for.
      deletedAt: dto.deleted === 'only' ? { not: null } : null,
      ...(dto.status ? { status: dto.status } : {}),
      ...(dto.q?.trim() ? { OR: [{ name: { contains: dto.q.trim(), mode: 'insensitive' } }, { slug: { contains: dto.q.trim(), mode: 'insensitive' } }] } : {}),
    };
    const rows = await this.db.tenant.findMany({
      where, take: take + 1, ...(dto.cursor ? { cursor: { id: dto.cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { ...LICENSE_SELECT, _count: { select: { memberships: true, branches: true } } },
    });
    const page = rows.slice(0, take);
    return {
      items: page.map(({ _count, ...t }) => ({ ...withLicense(t), counts: { members: _count.memberships, branches: _count.branches } })),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    };
  }

  async get(id: string) {
    const tenant = await this.db.tenant.findUnique({ where: { id }, select: LICENSE_SELECT });
    if (!tenant) throw new NotFoundException('Company not found');
    const [activeMembers, branches, countries, owner] = await Promise.all([
      this.db.tenantMembership.count({ where: { tenantId: id, isActive: true } }),
      this.db.branch.count({ where: { tenantId: id, isActive: true } }),
      this.db.tenantCountry.findMany({ where: { tenantId: id }, select: { countryCode: true, isActive: true }, orderBy: { countryCode: 'asc' } }),
      this.db.tenantMembership.findFirst({ where: { tenantId: id, role: 'OWNER' }, select: { user: { select: { email: true, firstName: true, lastName: true } } } }),
    ]);
    const assistantUsage = await this.db.tenantAiUsage.findFirst({ where: { tenantId: id, month: new Date().toISOString().slice(0,7) }, select: { messages: true, inputTokens: true, outputTokens: true } });
    return { ...withLicense(tenant), usage: { activeMembers, activeBranches: branches }, assistant: { enabled: (tenant as any).assistantEnabled, ownerEnabled: (tenant as any).assistantOwnerEnabled, used: assistantUsage?.messages ?? 0, limit: (tenant as any).assistantMonthlyMessages, inputTokens: assistantUsage?.inputTokens ?? 0, outputTokens: assistantUsage?.outputTokens ?? 0 }, countries, owner: owner?.user ?? null };
  }

  async suspend(adminId: string, id: string, dto: SuspendTenantDto, meta: Record<string, unknown> = {}) {
    return this.db.$transaction(async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id }, select: { status: true, deletedAt: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      if (tenant.deletedAt) throw new ConflictException('This company is deleted; restore it first');
      if (tenant.status === 'SUSPENDED') throw new ConflictException('This company is already suspended');
      const reason = dto.reason.trim();
      const updated = await tx.tenant.update({ where: { id }, data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: reason }, select: LICENSE_SELECT });
      // Access tokens stop working on the next request (JwtStrategy re-checks status); end refresh tokens too.
      const revoked = await tx.refreshToken.updateMany({ where: { tenantId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record(tx, { adminId, action: 'TENANT_SUSPENDED', targetTenantId: id, metadata: { ...meta, from: tenant.status, reason, refreshTokensRevoked: revoked.count } });
      return withLicense(updated);
    });
  }

  async reactivate(adminId: string, id: string, dto: ReactivateTenantDto, meta: Record<string, unknown> = {}) {
    return this.db.$transaction(async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id }, select: { status: true, deletedAt: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      if (tenant.deletedAt) throw new ConflictException('This company is deleted; restore it first');
      if (tenant.status !== 'SUSPENDED') throw new ConflictException('Only a suspended company can be reactivated');
      const status = dto.status ?? 'ACTIVE';
      const updated = await tx.tenant.update({ where: { id }, data: { status, suspendedAt: null, suspendedReason: null }, select: LICENSE_SELECT });
      await this.audit.record(tx, { adminId, action: 'TENANT_REACTIVATED', targetTenantId: id, metadata: { ...meta, to: status } });
      return withLicense(updated);
    });
  }

  /** Soft delete: hides the company and ends every session. Nothing is removed from the database. */
  async softDelete(adminId: string, id: string, dto: DeleteTenantDto) {
    return this.db.$transaction(async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id }, select: { slug: true, status: true, deletedAt: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      if (tenant.deletedAt) throw new ConflictException('This company is already deleted');
      if (dto.confirmSlug !== tenant.slug) throw new UnprocessableEntityException('Type the company workspace name exactly to confirm');
      const now = new Date();
      const updated = await tx.tenant.update({ where: { id }, data: { status: 'CANCELLED', deletedAt: now, deletedReason: dto.reason.trim(), sessionsRevokedAt: now }, select: LICENSE_SELECT });
      const revoked = await tx.refreshToken.updateMany({ where: { tenantId: id, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.record(tx, { adminId, action: 'TENANT_DELETED', targetTenantId: id, metadata: { from: tenant.status, reason: dto.reason.trim(), refreshTokensRevoked: revoked.count } });
      return withLicense(updated);
    });
  }

  /** Brings a deleted company back as SUSPENDED, so someone must deliberately reactivate it. */
  async restore(adminId: string, id: string) {
    return this.db.$transaction(async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id }, select: { deletedAt: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      if (!tenant.deletedAt) throw new ConflictException('This company is not deleted');
      const updated = await tx.tenant.update({ where: { id }, data: { deletedAt: null, deletedReason: null, status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: 'Restored after deletion. Check the licence, then reactivate.' }, select: LICENSE_SELECT });
      await this.audit.record(tx, { adminId, action: 'TENANT_RESTORED', targetTenantId: id, metadata: { deletedAt: tenant.deletedAt.toISOString() } });
      return withLicense(updated);
    });
  }

  async updateLicense(adminId: string, id: string, dto: UpdateLicenseDto, meta: Record<string, unknown> = {}) {
    const { note, ...fields } = dto;
    if (!Object.values(fields).some(v => v !== undefined)) throw new UnprocessableEntityException('Nothing to change');
    return this.db.$transaction(async tx => {
      const before = await tx.tenant.findUnique({ where: { id }, select: LICENSE_SELECT });
      if (!before) throw new NotFoundException('Company not found');
      if (before.deletedAt) throw new ConflictException('This company is deleted; restore it first');
      if (fields.status !== undefined && before.status === 'SUSPENDED') throw new UnprocessableEntityException('This company is suspended; reactivate it first');

      const data: Prisma.TenantUpdateInput = {};
      if (fields.edition !== undefined) data.edition = fields.edition;
      if (fields.status !== undefined) data.status = fields.status;
      if (fields.graceDays !== undefined) data.graceDays = fields.graceDays;
      if (fields.maxUsers !== undefined) data.maxUsers = fields.maxUsers;
      if (fields.maxBranches !== undefined) data.maxBranches = fields.maxBranches;
      if (fields.trialEndsAt !== undefined) data.trialEndsAt = fields.trialEndsAt === null ? null : new Date(fields.trialEndsAt);
      if (fields.subscriptionEndsAt !== undefined) data.subscriptionEndsAt = fields.subscriptionEndsAt === null ? null : new Date(fields.subscriptionEndsAt);
      for (const k of ['trialEndsAt', 'subscriptionEndsAt'] as const) {
        const v = data[k]; if (v instanceof Date && Number.isNaN(v.getTime())) throw new UnprocessableEntityException(`${k} is not a valid date`);
      }

      const after = await tx.tenant.update({ where: { id }, data, select: LICENSE_SELECT });
      // Record only what actually changed.
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const prev = before as Record<string, unknown>; const next = after as Record<string, unknown>;
      const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
      for (const key of Object.keys(data)) {
        const from = plain(prev[key]); const to = plain(next[key]);
        if (from !== to) changes[key] = { from, to };
      }
      if (after.status === 'CANCELLED' && before.status !== 'CANCELLED') {
        await tx.refreshToken.updateMany({ where: { tenantId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await this.audit.record(tx, { adminId, action: 'TENANT_LICENSE_UPDATED', targetTenantId: id, metadata: { ...meta, changes, ...(note?.trim() ? { note: note.trim() } : {}) } });
      return withLicense(after);
    });
  }


  async updateAssistant(adminId: string, id: string, dto: UpdateTenantAssistantDto) {
    const { note, ...fields } = dto;
    if (!Object.values(fields).some(v => v !== undefined)) throw new UnprocessableEntityException('Nothing to change');
    return this.db.$transaction(async tx => {
      const before = await tx.tenant.findUnique({ where: { id }, select: { id: true, assistantEnabled: true, assistantMonthlyMessages: true } });
      if (!before) throw new NotFoundException('Company not found');
      const data: any = {}; if (fields.enabled !== undefined) data.assistantEnabled = fields.enabled; if (fields.monthlyMessages !== undefined) data.assistantMonthlyMessages = fields.monthlyMessages;
      const after: any = await tx.tenant.update({ where: { id }, data, select: { id: true, assistantEnabled: true, assistantOwnerEnabled: true, assistantMonthlyMessages: true } });
      const changes: Record<string,{from:unknown;to:unknown}> = {}; for (const key of Object.keys(data)) if ((before as any)[key] !== (after as any)[key]) changes[key] = {from:(before as any)[key],to:(after as any)[key]};
      if (Object.keys(changes).length) await this.audit.record(tx,{adminId,action:'TENANT_ASSISTANT_UPDATED',targetTenantId:id,metadata:{changes,...(note?.trim()?{note:note.trim()}:{})}});
      return after;
    });
  }

  async stats() {
    const now = new Date();
    const soon = new Date(now.getTime() + EXPIRING_DAYS * 24 * 60 * 60 * 1000);
    const [byStatus, byEdition, dated] = await Promise.all([
      this.db.tenant.groupBy({ by: ['status'], where: { deletedAt: null }, _count: { _all: true } }),
      this.db.tenant.groupBy({ by: ['edition'], where: { deletedAt: null }, _count: { _all: true } }),
      // Only live companies with an end date matter for expiry; the list is small (one row per company).
      this.db.tenant.findMany({ where: { deletedAt: null, status: { in: ['TRIAL', 'ACTIVE'] }, OR: [{ trialEndsAt: { not: null } }, { subscriptionEndsAt: { not: null } }] }, select: LICENSE_SELECT, take: 5000 }),
    ]);
    const evaluated = dated.map(t => ({ t, l: evaluateLicense(t, now) }));
    const expiring = evaluated.filter(({ l }) => l.state !== 'GRACE' && l.allowed && l.endsAt && l.endsAt <= soon);
    return {
      total: byStatus.reduce((n, r) => n + r._count._all, 0),
      byStatus: Object.fromEntries(byStatus.map(r => [r.status, r._count._all])),
      byEdition: Object.fromEntries(byEdition.map(r => [r.edition, r._count._all])),
      inGrace: evaluated.filter(({ l }) => l.state === 'GRACE').length,
      expired: evaluated.filter(({ l }) => l.state === 'EXPIRED').length,
      expiringWithinDays: EXPIRING_DAYS,
      expiring: expiring.sort((a, b) => a.l.endsAt!.getTime() - b.l.endsAt!.getTime()).slice(0, 25).map(({ t, l }) => ({ id: t.id, name: t.name, slug: t.slug, status: t.status, endsAt: l.endsAt })),
    };
  }

  async auditLog(dto: ListAuditDto) {
    const take = Math.min(200, Math.max(1, dto.take ?? 50));
    return this.db.platformAuditLog.findMany({
      where: { ...(dto.tenantId ? { targetTenantId: dto.tenantId } : {}), ...(dto.action ? { action: dto.action } : {}) },
      orderBy: { createdAt: 'desc' }, take,
      select: { id: true, adminId: true, action: true, targetTenantId: true, metadata: true, ipAddress: true, createdAt: true, admin: { select: { email: true, name: true } } },
    });
  }
}
