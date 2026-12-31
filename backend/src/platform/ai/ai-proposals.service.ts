import { ConflictException, GoneException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PlatformPrismaService } from '../../database/platform-prisma.service';
import { PlatformAuditService } from '../platform-audit.service';
import { PlatformTenantsService } from '../platform-tenants.service';
import { LicenseParams, ReactivateParams, SuspendParams, describeLicenseChanges } from './validate';

export const PROPOSAL_TTL_MS = 30 * 60_000;
export const MAX_PENDING = 20;
export type ProposalKind = 'SUSPEND_TENANT' | 'REACTIVATE_TENANT' | 'UPDATE_LICENSE';
type Params = SuspendParams | ReactivateParams | LicenseParams;

const SELECT = { id: true, kind: true, status: true, summary: true, rationale: true, targetTenantId: true, params: true, expiresAt: true, createdAt: true, decidedAt: true, result: true } as const;

/**
 * Proposals are the only way the assistant can ask for a change. Creating one executes nothing. Approving
 * one runs the same service methods the console buttons use, as the signed-in admin, once, within 30
 * minutes, and the action is audited with `via: "ai"`.
 */
@Injectable()
export class PlatformAiProposalsService {
  constructor(private readonly db: PlatformPrismaService, private readonly tenants: PlatformTenantsService, private readonly audit: PlatformAuditService) {}

  /** The summary is written here from validated params, never taken from the model. */
  static summarize(kind: ProposalKind, tenantName: string, params: Params): string {
    if (kind === 'SUSPEND_TENANT') return `Suspend ${tenantName}. Reason recorded: "${(params as SuspendParams).reason}". All of its users lose access immediately.`;
    if (kind === 'REACTIVATE_TENANT') return `Reactivate ${tenantName} as ${(params as ReactivateParams).status ?? 'ACTIVE'}.`;
    return `Change ${tenantName}'s licence: ${describeLicenseChanges((params as LicenseParams).fields)}.`;
  }

  async create(adminId: string, kind: ProposalKind, tenant: { id: string; name: string }, params: Params, rationale?: string) {
    await this.expireOld(adminId);
    const pending = await this.db.platformAiProposal.count({ where: { adminId, status: 'PENDING' } });
    if (pending >= MAX_PENDING) throw new UnprocessableEntityException('Too many proposals are waiting. Approve or reject some first.');
    const row = await this.db.platformAiProposal.create({
      data: { adminId, kind, targetTenantId: tenant.id, params: params as object, summary: PlatformAiProposalsService.summarize(kind, tenant.name, params), rationale: rationale ?? null, expiresAt: new Date(Date.now() + PROPOSAL_TTL_MS) },
      select: SELECT,
    });
    await this.audit.record(this.db, { adminId, action: 'AI_PROPOSAL_CREATED', targetTenantId: tenant.id, metadata: { proposalId: row.id, kind } });
    return row;
  }

  async list(adminId: string, status?: string, take = 20) {
    await this.expireOld(adminId);
    return this.db.platformAiProposal.findMany({ where: { adminId, ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: Math.min(50, Math.max(1, take)), select: SELECT });
  }

  async getMany(adminId: string, ids: string[]) {
    return this.db.platformAiProposal.findMany({ where: { adminId, id: { in: ids } }, orderBy: { createdAt: 'asc' }, select: SELECT });
  }

  private async expireOld(adminId: string) {
    await this.db.platformAiProposal.updateMany({ where: { adminId, status: 'PENDING', expiresAt: { lt: new Date() } }, data: { status: 'EXPIRED' } });
  }

  async reject(adminId: string, id: string) {
    const res = await this.db.platformAiProposal.updateMany({ where: { id, adminId, status: 'PENDING' }, data: { status: 'REJECTED', decidedAt: new Date() } });
    if (res.count !== 1) await this.explain(adminId, id);
    const row = await this.db.platformAiProposal.findFirst({ where: { id, adminId }, select: SELECT });
    await this.audit.record(this.db, { adminId, action: 'AI_PROPOSAL_REJECTED', targetTenantId: row?.targetTenantId ?? null, metadata: { proposalId: id } });
    return row;
  }

  async approve(adminId: string, id: string) {
    // Claim the proposal atomically: two taps, or two tabs, can never run it twice.
    const claimed = await this.db.platformAiProposal.updateMany({ where: { id, adminId, status: 'PENDING', expiresAt: { gt: new Date() } }, data: { status: 'APPROVED', decidedAt: new Date() } });
    if (claimed.count !== 1) await this.explain(adminId, id);
    const p = await this.db.platformAiProposal.findFirst({ where: { id, adminId }, select: SELECT });
    if (!p) throw new NotFoundException('Proposal not found');
    const meta = { via: 'ai', proposalId: id };
    await this.audit.record(this.db, { adminId, action: 'AI_PROPOSAL_APPROVED', targetTenantId: p.targetTenantId, metadata: { proposalId: id, kind: p.kind } });
    try {
      const params = p.params as Params; const tenantId = (params as { tenantId: string }).tenantId;
      if (p.kind === 'SUSPEND_TENANT') await this.tenants.suspend(adminId, tenantId, { reason: (params as SuspendParams).reason }, meta);
      else if (p.kind === 'REACTIVATE_TENANT') await this.tenants.reactivate(adminId, tenantId, { status: (params as ReactivateParams).status }, meta);
      else if (p.kind === 'UPDATE_LICENSE') await this.tenants.updateLicense(adminId, tenantId, { ...(params as LicenseParams).fields, ...((params as LicenseParams).note ? { note: (params as LicenseParams).note } : {}) } as never, meta);
      else throw new UnprocessableEntityException('Unknown proposal type');
      return this.finish(id, 'APPROVED', { ok: true });
    } catch (e) {
      const named = (e as { name?: string }).name?.endsWith('Exception');
      return this.finish(id, 'FAILED', { ok: false, error: named ? (e as Error).message : 'The change could not be applied.' });
    }
  }

  private finish(id: string, status: string, result: object) {
    return this.db.platformAiProposal.update({ where: { id }, data: { status, result }, select: SELECT });
  }

  private async explain(adminId: string, id: string): Promise<never> {
    const row = await this.db.platformAiProposal.findFirst({ where: { id, adminId }, select: { status: true, expiresAt: true } });
    if (!row) throw new NotFoundException('Proposal not found');
    if (row.status === 'PENDING' || row.status === 'EXPIRED') {
      await this.db.platformAiProposal.updateMany({ where: { id, adminId, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      throw new GoneException('This proposal expired. Ask the assistant again.');
    }
    throw new ConflictException(`This proposal was already ${row.status.toLowerCase()}.`);
  }
}
