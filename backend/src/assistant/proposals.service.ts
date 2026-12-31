import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AccountingService } from '../accounting/accounting.service';
import { CreateJournalDto } from '../accounting/dto/create-journal.dto';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';

const ELIGIBLE: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];
const DECIMAL = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/;
const cleanText = (v: unknown, name: string, max: number) => {
  if (typeof v !== 'string' || !v.trim() || v.trim() !== v || v.length > max) throw new BadRequestException(`Invalid ${name}`);
  return v;
};
@Injectable()
export class AssistantProposalsService {
  constructor(private readonly db: TenantPrismaService, private readonly accounting: AccountingService) {}
  private assertRole(p: TenantPrincipal) { if (!ELIGIBLE.includes(p.role as UserRole)) throw new ForbiddenException('Your role cannot manage correcting journal proposals'); }

  async create(p: TenantPrincipal, raw: any) {
    this.assertRole(p);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['branchId','transactionDate','description','reference','lines'].includes(k))) throw new BadRequestException('Invalid proposal input');
    const branchId = cleanText(raw.branchId, 'branchId', 128);
    const description = cleanText(raw.description, 'description', 240);
    const reference = raw.reference === undefined ? undefined : cleanText(raw.reference, 'reference', 120);
    const transactionDate = new Date(raw.transactionDate);
    if (typeof raw.transactionDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(raw.transactionDate) || !Number.isFinite(transactionDate.getTime())) throw new BadRequestException('Invalid transactionDate');
    if (!Array.isArray(raw.lines) || raw.lines.length < 2 || raw.lines.length > 100) throw new BadRequestException('A proposal must contain 2 to 100 journal lines');
    const lines = raw.lines.map((line: any, i: number) => {
      if (!line || typeof line !== 'object' || Object.keys(line).some(k => !['accountId','description','debit','credit','currencyCode'].includes(k))) throw new BadRequestException(`Invalid line ${i+1}`);
      const accountId = cleanText(line.accountId, `line ${i+1} accountId`, 128);
      const currencyCode = cleanText(line.currencyCode, `line ${i+1} currencyCode`, 3).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currencyCode)) throw new BadRequestException(`Invalid currency on line ${i+1}`);
      const debit = String(line.debit), credit = String(line.credit);
      if (!DECIMAL.test(debit) || !DECIMAL.test(credit)) throw new BadRequestException(`Invalid amount on line ${i+1}`);
      const d = new Prisma.Decimal(debit), c = new Prisma.Decimal(credit);
      if (d.isNegative() || c.isNegative() || (d.gt(0) === c.gt(0))) throw new BadRequestException(`Line ${i+1} must have either a positive debit or credit`);
      return { accountId, description: line.description === undefined ? undefined : cleanText(line.description, `line ${i+1} description`, 240), debit, credit, currencyCode };
    });
    return this.db.runAudited(p.tenantId, p.userId, async tx => {
      // Same validation as a real journal (branch, active accounts, effective FX, balance): nothing to drift.
      const prepared = await this.accounting.prepareJournal(tx, p.tenantId, { branchId, transactionDate: transactionDate.toISOString(), description, reference, lines });
      // Separation of duties: a proposal nobody else may approve would only sit there until it expires.
      const approvers = await (tx as any).tenantMembership.count({ where: { tenantId: p.tenantId, isActive: true, role: { in: ELIGIBLE }, userId: { not: p.userId }, user: { isActive: true } } });
      if (approvers < 1) throw new ConflictException('This company has no other active OWNER, ADMIN or ACCOUNTANT who could approve a correcting entry, and you cannot approve your own. Add a second approver first, or post the correction through the normal accounting screen.');
      const row = await (tx as any).assistantJournalProposal.create({ data: { tenantId: p.tenantId, proposerUserId: p.userId, branchId, transactionDate, description, reference, lines, expiresAt: new Date(Date.now() + 30 * 60 * 1000) } });
      return { id: row.id, status: row.status, expiresAt: row.expiresAt, summary: { branchId, transactionDate, description, lineCount: lines.length, baseDebit: prepared.debit.toString(), baseCredit: prepared.credit.toString(), baseCurrencyCode: prepared.baseCurrencyCode } };
    }, { action: 'ASSISTANT_JOURNAL_PROPOSAL_CREATED', entityType: 'AssistantJournalProposal', entityId: r => r.id, metadata: r => ({ expiresAt: r.expiresAt, lineCount: r.summary.lineCount }) });
  }

  list(p: TenantPrincipal) {
    this.assertRole(p);
    return this.db.run(p.tenantId, async (tx: any) => {
      const expired = await tx.assistantJournalProposal.findMany({ where: { tenantId: p.tenantId, status: 'PENDING', expiresAt: { lte: new Date() } }, select: { id: true } });
      for (const row of expired) {
        const changed = await tx.assistantJournalProposal.updateMany({ where: { tenantId: p.tenantId, id: row.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
        if (changed.count) await tx.auditLog.create({ data: { tenantId: p.tenantId, actorUserId: null, action: 'ASSISTANT_JOURNAL_PROPOSAL_EXPIRED', entityType: 'AssistantJournalProposal', entityId: row.id, metadata: {} } });
      }
      const rows = await tx.assistantJournalProposal.findMany({ where: { tenantId: p.tenantId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, proposerUserId: true, branchId: true, transactionDate: true, description: true, reference: true, lines: true, status: true, expiresAt: true, createdAt: true } });
      if (!rows.length) return [];
      // Reviewers need names, not ids. Read-only, tenant-scoped lookups; no emails or other personal data.
      const accountIds = [...new Set(rows.flatMap((r: any) => (r.lines as any[]).map(l => l.accountId)))];
      const [tenant, branches, accounts, members] = await Promise.all([
        tx.tenant.findUnique({ where: { id: p.tenantId }, select: { baseCurrencyCode: true } }),
        tx.branch.findMany({ where: { tenantId: p.tenantId, id: { in: [...new Set(rows.map((r: any) => r.branchId))] } }, select: { id: true, name: true, code: true } }),
        tx.account.findMany({ where: { tenantId: p.tenantId, id: { in: accountIds } }, select: { id: true, code: true, name: true } }),
        tx.tenantMembership.findMany({ where: { tenantId: p.tenantId, userId: { in: [...new Set(rows.map((r: any) => r.proposerUserId))] } }, select: { userId: true, user: { select: { firstName: true, lastName: true } } } }),
      ]);
      const byId = <T extends { id: string }>(xs: T[]) => new Map(xs.map(x => [x.id, x]));
      const branchMap = byId(branches), accountMap = byId(accounts), memberMap = new Map(members.map((m: any) => [m.userId, m.user]));
      const out = [];
      for (const r of rows) {
        let baseDebit: string | null = null, baseCredit: string | null = null;
        try { const t = await this.accounting.baseTotals(tx, p.tenantId, tenant.baseCurrencyCode, r.transactionDate, r.lines as any[]); baseDebit = t.debit.toString(); baseCredit = t.credit.toString(); } catch { /* rate missing now: approval will re-check and refuse */ }
        const b: any = branchMap.get(r.branchId), u: any = memberMap.get(r.proposerUserId);
        out.push({
          ...r,
          branchName: b ? `${b.name} (${b.code})` : null,
          proposerName: u ? `${u.firstName} ${u.lastName}`.trim() : null,
          baseCurrencyCode: tenant.baseCurrencyCode, baseDebit, baseCredit,
          lines: (r.lines as any[]).map(l => { const a: any = accountMap.get(l.accountId); return { ...l, accountCode: a ? a.code : null, accountName: a ? a.name : null }; }),
        });
      }
      return out;
    });
  }

  async approve(p: TenantPrincipal, id: string) {
    this.assertRole(p);
    const result = await this.db.runAudited(p.tenantId, p.userId, async tx => {
      const proposal = await (tx as any).assistantJournalProposal.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!proposal) throw new NotFoundException('Proposal not found');
      if (proposal.proposerUserId === p.userId) throw new ForbiddenException('The proposer cannot approve their own proposal');
      if (proposal.status !== 'PENDING') throw new ConflictException('Proposal is no longer pending');
      if (proposal.expiresAt <= new Date()) {
        await (tx as any).assistantJournalProposal.updateMany({ where: { tenantId: p.tenantId, id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
        return { expired: true, proposalId: id };
      }
      const claimed = await (tx as any).assistantJournalProposal.updateMany({ where: { tenantId: p.tenantId, id, status: 'PENDING', expiresAt: { gt: new Date() }, proposerUserId: { not: p.userId } }, data: { status: 'APPROVED', approvedBy: p.userId, approvedAt: new Date() } });
      if (claimed.count !== 1) throw new ConflictException('Proposal changed concurrently or expired');
      const dto: CreateJournalDto = { branchId: proposal.branchId, transactionDate: proposal.transactionDate.toISOString(), description: proposal.description, reference: proposal.reference || undefined, lines: proposal.lines as any };
      const journal = await this.accounting.createJournalInTransaction(tx, p.tenantId, p.userId, dto);
      await tx.auditLog.create({ data: { tenantId: p.tenantId, actorUserId: p.userId, action: 'JOURNAL_CREATED', entityType: 'JournalEntry', entityId: journal.id, metadata: { journalNumber: journal.journalNumber, branchId: journal.branchId, lineCount: dto.lines.length, via: 'assistant', proposalId: id } } });
      await (tx as any).assistantJournalProposal.update({ where: { id }, data: { journalEntryId: journal.id } });
      return { expired: false, proposalId: id, journalEntryId: journal.id, journalNumber: journal.journalNumber, status: journal.status };
    }, { action: r => (r.expired ? 'ASSISTANT_JOURNAL_PROPOSAL_EXPIRED' : 'ASSISTANT_JOURNAL_PROPOSAL_APPROVED'), entityType: 'AssistantJournalProposal', entityId: r => r.proposalId, metadata: r => ({ expired: r.expired, journalEntryId: r.journalEntryId || null }) });
    if (result.expired) throw new ConflictException('Proposal has expired and cannot be approved');
    return result;
  }

  async reject(p: TenantPrincipal, id: string) {
    this.assertRole(p);
    return this.db.runAudited(p.tenantId, p.userId, async tx => {
      const changed = await (tx as any).assistantJournalProposal.updateMany({ where: { tenantId: p.tenantId, id, status: 'PENDING', expiresAt: { gt: new Date() } }, data: { status: 'REJECTED', rejectedBy: p.userId, rejectedAt: new Date() } });
      if (changed.count !== 1) throw new ConflictException('Proposal not found, expired or no longer pending');
      return { proposalId: id, status: 'REJECTED' };
    }, { action: 'ASSISTANT_JOURNAL_PROPOSAL_REJECTED', entityType: 'AssistantJournalProposal', entityId: r => r.proposalId, metadata: () => ({}) });
  }
}
