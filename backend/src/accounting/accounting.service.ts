import { randomUUID } from 'crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { CreateJournalDto } from './dto/create-journal.dto';
@Injectable()
export class AccountingService {
  constructor(private readonly db: TenantPrismaService) {}
  listAccounts(tenantId: string) { return this.db.run(tenantId, tx => tx.account.findMany({ where: { tenantId, isActive: true }, orderBy: { code: 'asc' }, take: 1000 })); }
  createAccount(tenantId: string, userId: string, dto: CreateAccountDto) { return this.db.runAudited(tenantId, userId, async tx => { try { return await tx.account.create({ data: { tenantId, code: dto.code.trim(), name: dto.name.trim(), type: dto.type, currencyCode: dto.currencyCode?.toUpperCase() } }); } catch (e) { if (this.unique(e)) throw new ConflictException('Account code already exists'); throw e; } }, { action: 'ACCOUNT_CREATED', entityType: 'Account', entityId: r => r.id, metadata: r => ({ code: r.code, type: r.type }) }); }
  async createJournal(tenantId: string, userId: string, dto: CreateJournalDto) {
    return this.db.runAudited(tenantId, userId, tx => this.createJournalInTransaction(tx, tenantId, userId, dto), { action: 'JOURNAL_CREATED', entityType: 'JournalEntry', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber, branchId: r.branchId, lineCount: dto.lines.length }) });
  }

  /** Effective exchange rate to the tenant base currency at a date (undefined when none exists). */
  async effectiveRate(tx: any, tenantId: string, from: string, base: string, at: Date): Promise<Prisma.Decimal | undefined> {
    if (from === base) return new Prisma.Decimal(1);
    const row = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: from, toCurrencyCode: base, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
    const rate = row?.rate;
    return rate && new Prisma.Decimal(rate).gt(0) ? new Prisma.Decimal(rate) : undefined;
  }

  /** Base-currency totals for display (assistant proposal list). Throws when a rate is missing. */
  async baseTotals(tx: any, tenantId: string, base: string, at: Date, lines: { debit: string; credit: string; currencyCode: string }[]) {
    let debit = new Prisma.Decimal(0), credit = new Prisma.Decimal(0);
    for (const l of lines) {
      const fx = await this.effectiveRate(tx, tenantId, l.currencyCode.toUpperCase(), base, at);
      if (!fx) throw new BadRequestException(`No effective exchange rate found for ${l.currencyCode} to ${base}`);
      debit = debit.add(new Prisma.Decimal(l.debit).mul(fx)); credit = credit.add(new Prisma.Decimal(l.credit).mul(fx));
    }
    return { debit, credit };
  }

  /** The ONE validation path for a journal: normal creation and assistant proposals both go through it. Writes nothing. */
  async prepareJournal(tx: any, tenantId: string, dto: CreateJournalDto) {
    const branch = await tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true } });
    if (!branch) throw new NotFoundException('Branch not found');
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    const ids = [...new Set(dto.lines.map(x => x.accountId))];
    const accounts = await tx.account.findMany({ where: { tenantId, id: { in: ids }, isActive: true }, select: { id: true } });
    if (accounts.length !== ids.length) throw new BadRequestException('One or more accounts are invalid');
    const at = new Date(dto.transactionDate);
    let debit = new Prisma.Decimal(0), credit = new Prisma.Decimal(0);
    const lines = await Promise.all(dto.lines.map(async (line, i) => {
      const d = new Prisma.Decimal(line.debit), c = new Prisma.Decimal(line.credit);
      const currencyCode = line.currencyCode.toUpperCase();
      if (!/^[A-Z]{3}$/.test(currencyCode)) throw new BadRequestException(`Journal line ${i + 1} has an invalid currency`);
      if (d.isNegative() || c.isNegative() || (d.gt(0) === c.gt(0))) throw new BadRequestException(`Journal line ${i + 1} must contain either a positive debit or credit`);
      const fx = await this.effectiveRate(tx, tenantId, currencyCode, tenant.baseCurrencyCode, at);
      if (!fx) throw new BadRequestException(`No effective exchange rate found for ${currencyCode} to ${tenant.baseCurrencyCode}`);
      const bd = d.mul(fx), bc = c.mul(fx); debit = debit.add(bd); credit = credit.add(bc);
      return { tenantId, accountId: line.accountId, description: line.description, debit: d, credit: c, currencyCode, exchangeRateToBase: fx, baseDebit: bd, baseCredit: bc };
    }));
    if (lines.length < 2 || debit.isZero() || !debit.equals(credit)) throw new BadRequestException('Journal must contain at least two lines and balance to a non-zero amount in tenant base currency');
    return { branch, baseCurrencyCode: tenant.baseCurrencyCode as string, lines, debit, credit };
  }

  /** Shared journal creation path for normal accounting and atomic assistant-proposal approval. */
  async createJournalInTransaction(tx: any, tenantId: string, userId: string, dto: CreateJournalDto) {
    const { branch, lines } = await this.prepareJournal(tx, tenantId, dto);
    // Parent first, then the lines as plain rows: a nested create cannot carry tenantId when two relations share it.
    const entry = await tx.journalEntry.create({ data: { tenantId, branchId: branch.id, journalNumber: `JRN-${randomUUID()}`, transactionDate: new Date(dto.transactionDate), description: dto.description.trim(), reference: dto.reference, createdBy: userId } });
    await tx.journalLine.createMany({ data: lines.map(l => ({ ...l, journalEntryId: entry.id })) });
    return tx.journalEntry.findFirstOrThrow({ where: { id: entry.id, tenantId }, include: { lines: true } });
  }
  listJournals(tenantId: string, skip = 0) { return this.db.run(tenantId, tx => tx.journalEntry.findMany({ where: { tenantId }, include: { lines: true, branch: { select: { id: true, name: true, code: true } } }, orderBy: [{ transactionDate: 'desc' }, { id: 'desc' }], take: 200, skip })); }
  postJournal(tenantId: string, id: string, userId: string) { return this.db.runAudited(tenantId, userId, async tx => { const row = await tx.journalEntry.findFirst({ where: { tenantId, id }, include: { lines: true } }); if (!row) throw new NotFoundException('Journal not found'); if (row.status !== 'DRAFT') throw new ConflictException('Only draft journals can be posted'); if (row.lines.length < 2) throw new BadRequestException('Journal needs at least two lines'); const lock = await tx.accountingSetting.findFirst({ where: { tenantId } }); if (lock?.lockedThrough && row.transactionDate.getTime() < lock.lockedThrough.getTime() + 86_400_000) throw new BadRequestException(`The books are closed through ${lock.lockedThrough.toISOString().slice(0, 10)}; use a later date`); const d = row.lines.reduce((a, x) => a.add(x.baseDebit), new Prisma.Decimal(0)); const c = row.lines.reduce((a, x) => a.add(x.baseCredit), new Prisma.Decimal(0)); if (!d.equals(c) || d.isZero()) throw new BadRequestException('Journal must balance to a non-zero amount'); const changed = await tx.journalEntry.updateMany({ where: { id, tenantId, status: 'DRAFT' }, data: { status: 'POSTED', postedAt: new Date(), postedBy: userId } }); if (changed.count !== 1) throw new ConflictException('Journal changed concurrently and can no longer be posted'); return tx.journalEntry.findFirstOrThrow({ where: { id, tenantId } }); }, { action: 'JOURNAL_POSTED', entityType: 'JournalEntry', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber }) }); }
  private unique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as { code?: string }).code === 'P2002'; }
}
