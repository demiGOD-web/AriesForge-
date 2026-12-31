import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { getRequestContext } from '../common/request-context';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AcceptLegalDto } from './dto/accept-legal.dto';

/** Printable single-line name, no markup, max 80 characters. */
export const cleanName = (s: string): string => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * Which versions of the Terms / Privacy Policy / DPA the signed-in user still has to agree to, and recording that they did.
 * Nothing here trusts the browser: pending versions are recomputed from the database and the caller must name all of them.
 */
@Injectable()
export class LegalService {
  constructor(private readonly db: TenantPrismaService, private readonly config: ConfigService) {}

  /** Keyed hash of the address (key derived from JWT_SECRET), so the address itself is never stored. */
  private ipHash(ip?: string): string | null {
    if (!ip) return null;
    const key = createHmac('sha256', 'legal-ip-hash').update(String(this.config.get<string>('JWT_SECRET') ?? '')).digest();
    return createHmac('sha256', key).update(ip).digest('hex');
  }

  async status(p: TenantPrincipal) {
    return this.db.run(p.tenantId, async (tx) => {
      const active = await tx.legalDocumentVersion.findMany({
        where: { isActive: true, effectiveAt: { lte: new Date() } },
        orderBy: { documentType: 'asc' },
        select: { id: true, documentType: true, version: true, contentUrl: true, effectiveAt: true },
      });
      const done = await tx.legalAcceptance.findMany({
        where: { userId: p.userId, documentVersionId: { in: active.map((a) => a.id) } },
        select: { documentVersionId: true, acceptedAt: true, acceptedName: true },
      });
      const byId = new Map(done.map((d) => [d.documentVersionId, d]));
      const documents = active.map((a) => ({ ...a, accepted: byId.has(a.id), acceptedAt: byId.get(a.id)?.acceptedAt ?? null, acceptedName: byId.get(a.id)?.acceptedName ?? null }));
      return { required: active.length > 0, accepted: documents.every((d) => d.accepted), documents };
    });
  }

  async accept(p: TenantPrincipal, dto: AcceptLegalDto) {
    if (dto.agree !== true) throw new BadRequestException('Please tick the box to agree.');
    const name = cleanName(dto.acceptedName);
    if (name.length < 2) throw new BadRequestException('Type your full name.');
    const ctx = getRequestContext();
    return this.db.runAudited(p.tenantId, p.userId, async (tx, audit) => {
      const active = await tx.legalDocumentVersion.findMany({
        where: { isActive: true, effectiveAt: { lte: new Date() } },
        select: { id: true, documentType: true, version: true },
      });
      const done = new Set((await tx.legalAcceptance.findMany({ where: { userId: p.userId, documentVersionId: { in: active.map((a) => a.id) } }, select: { documentVersionId: true } })).map((r) => r.documentVersionId));
      const pending = active.filter((a) => !done.has(a.id));
      if (pending.length === 0) return { accepted: [] as string[] };
      const shown = new Set(dto.documentVersionIds);
      if (!pending.every((a) => shown.has(a.id))) throw new ConflictException('The terms were updated. Reload the page and read them again.');
      await tx.legalAcceptance.createMany({
        data: pending.map((a) => ({
          userId: p.userId, documentVersionId: a.id, acceptedName: name, onBehalfOfTenantId: p.tenantId,
          ipHash: this.ipHash(ctx?.ip), userAgent: ctx?.userAgent ? ctx.userAgent.slice(0, 255) : null,
        })),
        skipDuplicates: true,
      });
      const accepted = pending.map((a) => `${a.documentType}@${a.version}`);
      audit.set({ documents: accepted });
      return { accepted };
    }, {
      action: (r) => (r.accepted.length ? 'LEGAL_ACCEPTED' : 'LEGAL_ACCEPT_NOOP'),
      entityType: 'LegalAcceptance',
      metadata: (r) => ({ count: r.accepted.length }),
    });
  }
}
