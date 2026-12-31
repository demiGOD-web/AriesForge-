import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { parseDay } from '../accounting/accounting-setup.service';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { LedgerJournal, rankCandidates } from './bank-math';
import { BookLineDto, CreateBankAccountDto, ImportStatementDto, ListBankLinesDto } from './dto/banking.dto';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;
const num = (n: number) => micro(n.toFixed(6));
/** Ledger journals that moved an account, one row per journal with the net movement. Reversed originals count with their reversals so the pair nets to nothing. */
export async function journalsOnAccount(tx: any, tenantId: string, accountId: string, range: { from?: Date; to?: Date }): Promise<LedgerJournal[]> {
  const at: any = {};
  if (range.from) at.gte = range.from;
  if (range.to) at.lt = range.to;
  const lines = await tx.journalLine.findMany({ where: { tenantId, accountId, journalEntry: { tenantId, status: { in: ['POSTED', 'REVERSED'] }, ...(Object.keys(at).length ? { transactionDate: at } : {}) } }, select: { journalEntryId: true, baseDebit: true, baseCredit: true, journalEntry: { select: { transactionDate: true } } }, take: 20000 });
  const by = new Map<string, LedgerJournal>();
  for (const l of lines) {
    const cur = by.get(l.journalEntryId) ?? { id: l.journalEntryId, at: l.journalEntry.transactionDate.getTime(), net: 0n };
    cur.net += micro(l.baseDebit) - micro(l.baseCredit); by.set(l.journalEntryId, cur);
  }
  return [...by.values()];
}

/** Bank accounts, statement lines, and matching them to what the books say. */
@Injectable()
export class BankingService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  accounts(tenantId: string) {
    return this.db.run(tenantId, async tx => {
      const rows = await tx.bankAccount.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, take: 100 });
      const counts = await tx.bankTransaction.groupBy({ by: ['bankAccountId', 'status'], where: { tenantId }, _count: { _all: true } });
      return rows.map((r: any) => ({ ...r, lines: Object.fromEntries(counts.filter((c: any) => c.bankAccountId === r.id).map((c: any) => [c.status, c._count._all])) }));
    });
  }

  createAccount(tenantId: string, userId: string, dto: CreateBankAccountDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const branch = await tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true }, select: { id: true } });
      if (!branch) throw new NotFoundException('Branch not found');
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      let accountId = dto.accountId;
      if (!accountId) { const m = await tx.accountMapping.findFirst({ where: { tenantId, role: 'BANK' } }); accountId = m?.accountId; }
      if (!accountId) throw new BadRequestException('Name the ledger account for this bank, or set an account for the BANK role first');
      const account = await tx.account.findFirst({ where: { tenantId, id: accountId, isActive: true } });
      if (!account || account.type !== 'ASSET') throw new BadRequestException('A bank account is kept in an active asset account');
      if (await tx.bankAccount.findFirst({ where: { tenantId, accountId }, select: { id: true } })) throw new ConflictException('That ledger account already belongs to a bank account');
      return tx.bankAccount.create({ data: { tenantId, branchId: dto.branchId, accountId, name: dto.name.trim(), bankName: dto.bankName.trim(), accountNumberLast4: dto.accountNumberLast4, currencyCode: tenant.baseCurrencyCode } });
    }, { action: 'BANK_ACCOUNT_CREATED', entityType: 'BankAccount', entityId: r => r.id, metadata: r => ({ name: r.name, bankName: r.bankName }) });
  }

  /** Adds statement lines. Importing the same file twice adds nothing the second time. */
  importStatement(tenantId: string, userId: string, bankAccountId: string, dto: ImportStatementDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const bank = await tx.bankAccount.findFirst({ where: { tenantId, id: bankAccountId, isActive: true } });
      if (!bank) throw new NotFoundException('Bank account not found');
      const seen = new Map<string, number>();
      const rows = dto.lines.map(l => {
        const amount = num(l.amount);
        if (amount === 0n) throw new BadRequestException('A statement line has an amount');
        const date = parseDay(l.date);
        if (date.getTime() > Date.now() + DAY_MS) throw new BadRequestException('A statement line cannot be dated in the future');
        const base = l.externalId ? `${bankAccountId}:${l.externalId.trim()}` : `${bankAccountId}:${l.date}:${fromMicro(amount)}:${l.description.trim().toLowerCase()}`;
        const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
        return { tenantId, bankAccountId, externalId: l.externalId ? base : `${base}#${n}`, transactionDate: date, description: l.description.trim(), amount: D(amount), currencyCode: bank.currencyCode };
      });
      const have = new Set((await tx.bankTransaction.findMany({ where: { tenantId, externalId: { in: rows.map(r => r.externalId) } }, select: { externalId: true } })).map((x: any) => x.externalId));
      const fresh = rows.filter(r => !have.has(r.externalId));
      if (new Set(fresh.map(r => r.externalId)).size !== fresh.length) throw new BadRequestException('Two lines in the file have the same bank id');
      if (fresh.length) await tx.bankTransaction.createMany({ data: fresh });
      return { id: bankAccountId, imported: fresh.length, duplicates: rows.length - fresh.length };
    }, { action: 'BANK_STATEMENT_IMPORTED', entityType: 'BankAccount', entityId: r => r.id, metadata: r => ({ imported: r.imported, duplicates: r.duplicates }) });
  }

  lines(tenantId: string, bankAccountId: string, q: ListBankLinesDto) {
    return this.db.run(tenantId, async tx => {
      if (!(await tx.bankAccount.findFirst({ where: { tenantId, id: bankAccountId }, select: { id: true } }))) throw new NotFoundException('Bank account not found');
      return tx.bankTransaction.findMany({ where: { tenantId, bankAccountId, ...(q.status ? { status: q.status as any } : {}) }, orderBy: [{ transactionDate: 'desc' }, { importedAt: 'desc' }], take: q.limit ?? 200 });
    });
  }

  private async line(tx: any, tenantId: string, id: string) {
    const t = await tx.bankTransaction.findFirst({ where: { tenantId, id }, include: { bankAccount: true } });
    if (!t) throw new NotFoundException('Statement line not found');
    return t;
  }

  /** Journals that moved this bank's ledger account by exactly the line's amount, close in date, and not yet matched to another line. */
  suggestions(tenantId: string, id: string) {
    return this.db.run(tenantId, async tx => {
      const t = await this.line(tx, tenantId, id);
      if (!t.bankAccount.accountId) return [];
      const at = t.transactionDate.getTime();
      const journals = await journalsOnAccount(tx, tenantId, t.bankAccount.accountId, { from: new Date(at - 15 * DAY_MS), to: new Date(at + 16 * DAY_MS) });
      const taken = new Set((await tx.bankTransaction.findMany({ where: { tenantId, bankAccountId: t.bankAccountId, matchedJournalEntryId: { not: null } }, select: { matchedJournalEntryId: true } })).map((x: any) => x.matchedJournalEntryId));
      const ranked = rankCandidates(micro(t.amount), at, journals.filter(j => !taken.has(j.id)));
      const entries = await tx.journalEntry.findMany({ where: { tenantId, id: { in: ranked.map(j => j.id) }, status: 'POSTED' }, select: { id: true, journalNumber: true, description: true, transactionDate: true } });
      const by = new Map<string, any>(entries.map((e: any) => [e.id, e]));
      return ranked.filter(j => by.has(j.id)).map(j => by.get(j.id));
    });
  }

  match(tenantId: string, userId: string, id: string, journalEntryId: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const t = await this.line(tx, tenantId, id);
      if (t.status !== 'UNMATCHED') throw new ConflictException('Only an unmatched line can be matched');
      if (!t.bankAccount.accountId) throw new BadRequestException('The bank account has no ledger account');
      const j = await tx.journalEntry.findFirst({ where: { tenantId, id: journalEntryId, status: 'POSTED' }, select: { id: true, journalNumber: true } });
      if (!j) throw new NotFoundException('Posted journal not found');
      const moved = (await journalsOnAccount(tx, tenantId, t.bankAccount.accountId, {})).find(x => x.id === j.id);
      if (!moved || moved.net !== micro(t.amount)) throw new BadRequestException('That journal did not move this bank account by the amount on the statement line');
      if (await tx.bankTransaction.findFirst({ where: { tenantId, bankAccountId: t.bankAccountId, matchedJournalEntryId: j.id }, select: { id: true } })) throw new ConflictException('That journal is already matched to another statement line');
      const done = await tx.bankTransaction.updateMany({ where: { id, tenantId, status: 'UNMATCHED' }, data: { status: 'MATCHED', matchedJournalEntryId: j.id } });
      if (done.count !== 1) throw new ConflictException('The line changed while it was being matched');
      return { id, journalNumber: j.journalNumber, status: 'MATCHED' };
    }, { action: 'BANK_LINE_MATCHED', entityType: 'BankTransaction', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber }) });
  }

  unmatch(tenantId: string, userId: string, id: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const t = await this.line(tx, tenantId, id);
      if (t.status !== 'MATCHED' && t.status !== 'IGNORED') throw new ConflictException('Only a matched or ignored line can be reopened; a reconciled line is final');
      const done = await tx.bankTransaction.updateMany({ where: { id, tenantId, status: t.status }, data: { status: 'UNMATCHED', matchedJournalEntryId: null } });
      if (done.count !== 1) throw new ConflictException('The line changed meanwhile');
      return { id, status: 'UNMATCHED', was: t.status };
    }, { action: 'BANK_LINE_REOPENED', entityType: 'BankTransaction', entityId: r => r.id, metadata: r => ({ was: r.was }) });
  }

  ignore(tenantId: string, userId: string, id: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const t = await this.line(tx, tenantId, id);
      if (t.status !== 'UNMATCHED') throw new ConflictException('Only an unmatched line can be ignored');
      const done = await tx.bankTransaction.updateMany({ where: { id, tenantId, status: 'UNMATCHED' }, data: { status: 'IGNORED' } });
      if (done.count !== 1) throw new ConflictException('The line changed meanwhile');
      return { id, status: 'IGNORED' };
    }, { action: 'BANK_LINE_IGNORED', entityType: 'BankTransaction', entityId: r => r.id, metadata: () => ({}) });
  }

  /** Books a statement line that has no document behind it (a bank charge, interest) against an account you choose, and matches it. */
  book(tenantId: string, userId: string, id: string, dto: BookLineDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const t = await this.line(tx, tenantId, id);
      if (t.status !== 'UNMATCHED') throw new ConflictException('Only an unmatched line can be booked');
      const bankLedger = t.bankAccount.accountId;
      if (!bankLedger) throw new BadRequestException('The bank account has no ledger account');
      if (dto.accountId === bankLedger) throw new BadRequestException('Pick the other side of the entry, not the bank account itself');
      const other = await tx.account.findFirst({ where: { tenantId, id: dto.accountId, isActive: true } });
      if (!other) throw new NotFoundException('Account not found');
      const amount = micro(t.amount), abs = amount < 0n ? -amount : amount;
      const setting = await tx.accountingSetting.findFirst({ where: { tenantId } });
      let at: Date = t.transactionDate;
      if (setting?.lockedThrough && at.getTime() < setting.lockedThrough.getTime() + DAY_MS) at = new Date(setting.lockedThrough.getTime() + DAY_MS);
      const number = (await this.numbers.issue(tx, tenantId, 'JOURNAL')).number;
      const entry = await tx.journalEntry.create({ data: { tenantId, branchId: t.bankAccount.branchId, journalNumber: number, transactionDate: at, description: (dto.description ?? `Bank: ${t.description}`).trim(), reference: t.externalId ?? undefined, createdBy: userId } });
      const mk = (accountId: string, debit: bigint, credit: bigint) => ({ tenantId, journalEntryId: entry.id, accountId, description: t.description, debit: D(debit), credit: D(credit), currencyCode: t.bankAccount.currencyCode, exchangeRateToBase: new Prisma.Decimal(1), baseDebit: D(debit), baseCredit: D(credit) });
      await tx.journalLine.createMany({ data: [mk(bankLedger, amount > 0n ? abs : 0n, amount < 0n ? abs : 0n), mk(other.id, amount < 0n ? abs : 0n, amount > 0n ? abs : 0n)] });
      const posted = await tx.journalEntry.updateMany({ where: { id: entry.id, tenantId, status: 'DRAFT' }, data: { status: 'POSTED', postedAt: new Date(), postedBy: userId } });
      const matched = await tx.bankTransaction.updateMany({ where: { id, tenantId, status: 'UNMATCHED' }, data: { status: 'MATCHED', matchedJournalEntryId: entry.id } });
      if (posted.count !== 1 || matched.count !== 1) throw new ConflictException('The line changed while it was being booked');
      return { id, journalNumber: number, status: 'MATCHED', amount: fromMicro(amount) };
    }, { action: 'BANK_LINE_BOOKED', entityType: 'BankTransaction', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber, amount: r.amount }) });
  }
}
