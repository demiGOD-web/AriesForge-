import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { dayText, parseDay } from './accounting-setup.service';
import { PlannedLine, planClose } from './posting-math';
import { CloseYearDto, ReverseJournalDto } from './dto/accounting-books.dto';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;
/** Journals that count in the books: posted ones, and reversed ones together with the journals that cancel them. */
export const COUNTED = ['POSTED', 'REVERSED'] as const;

@Injectable()
export class LedgerService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  private async openDay(tx: any, tenantId: string, day: Date) {
    const s = await tx.accountingSetting.findFirst({ where: { tenantId } });
    if (s?.lockedThrough && day.getTime() < s.lockedThrough.getTime() + DAY_MS) throw new BadRequestException(`The books are closed through ${dayText(s.lockedThrough)}; pick a later date`);
  }

  /** Cancels a posted journal with a new one that swaps every debit and credit. Nothing is ever edited or deleted. */
  reverseJournal(tenantId: string, userId: string, id: string, dto: ReverseJournalDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const orig = await tx.journalEntry.findFirst({ where: { tenantId, id }, include: { lines: true } });
      if (!orig) throw new NotFoundException('Journal not found');
      if (orig.status !== 'POSTED') throw new ConflictException('Only a posted journal can be reversed');
      if (await tx.journalEntry.findFirst({ where: { tenantId, reversalOfId: id }, select: { id: true } })) throw new ConflictException('This journal has already been reversed');
      const now = new Date();
      const day = dto.date ? parseDay(dto.date) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      await this.openDay(tx, tenantId, day);
      const number = (await this.numbers.issue(tx, tenantId, 'JOURNAL')).number;
      const rev = await tx.journalEntry.create({ data: { tenantId, branchId: orig.branchId, journalNumber: number, transactionDate: day, description: `Reversal of ${orig.journalNumber}: ${dto.reason.trim()}`, reference: orig.journalNumber, reversalOfId: orig.id, isClosing: orig.isClosing, createdBy: userId } });
      await tx.journalLine.createMany({ data: orig.lines.map((l: any) => ({ tenantId, journalEntryId: rev.id, accountId: l.accountId, description: l.description, debit: l.credit, credit: l.debit, currencyCode: l.currencyCode, exchangeRateToBase: l.exchangeRateToBase, baseDebit: l.baseCredit, baseCredit: l.baseDebit })) });
      const posted = await tx.journalEntry.updateMany({ where: { id: rev.id, tenantId, status: 'DRAFT' }, data: { status: 'POSTED', postedAt: new Date(), postedBy: userId } });
      const marked = await tx.journalEntry.updateMany({ where: { id: orig.id, tenantId, status: 'POSTED' }, data: { status: 'REVERSED' } });
      if (posted.count !== 1 || marked.count !== 1) throw new ConflictException('The journal changed while it was being reversed');
      return { id: rev.id, journalNumber: number, reverses: orig.journalNumber, reason: dto.reason.trim() };
    }, { action: 'JOURNAL_REVERSED', entityType: 'JournalEntry', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber, reverses: r.reverses, reason: r.reason }) });
  }

  /** Moves a period's revenue and expense balances into retained earnings with one closing journal. */
  async closeYear(tenantId: string, userId: string, dto: CloseYearDto) {
    const from = parseDay(dto.from), to = parseDay(dto.to);
    if (to.getTime() < from.getTime()) throw new BadRequestException('The end date is before the start date');
    if (to.getTime() - from.getTime() > 400 * DAY_MS) throw new BadRequestException('A closing period is at most about a year');
    return this.db.runAudited(tenantId, userId, async tx => {
      const branch = await tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true }, select: { id: true } });
      if (!branch) throw new NotFoundException('Branch not found');
      const re = await tx.accountMapping.findFirst({ where: { tenantId, role: 'RETAINED_EARNINGS' } });
      if (!re) throw new BadRequestException('Set an account for RETAINED_EARNINGS first');
      await this.openDay(tx, tenantId, to);
      for (const c of await tx.journalEntry.findMany({ where: { tenantId, isClosing: true, sourceType: 'YEAR_END', status: 'POSTED' }, select: { sourceId: true } })) {
        const [a, b] = String(c.sourceId).split('..');
        if (a <= dto.to && dto.from <= b) throw new ConflictException(`A closing journal for ${a} to ${b} already covers part of this period; reverse it first`);
      }
      const groups = await tx.journalLine.groupBy({ by: ['accountId'], where: { tenantId, account: { type: { in: ['REVENUE', 'EXPENSE'] } }, journalEntry: { tenantId, isClosing: false, status: { in: [...COUNTED] }, transactionDate: { gte: from, lt: new Date(to.getTime() + DAY_MS) } } }, _sum: { baseDebit: true, baseCredit: true } });
      const lines: PlannedLine[] = planClose(groups.map((g: any) => ({ accountId: g.accountId, net: micro(g._sum.baseDebit ?? 0) - micro(g._sum.baseCredit ?? 0) })), re.accountId);
      if (lines.length < 2) throw new BadRequestException('Nothing to close in this period');
      const number = (await this.numbers.issue(tx, tenantId, 'JOURNAL')).number;
      const entry = await tx.journalEntry.create({ data: { tenantId, branchId: branch.id, journalNumber: number, transactionDate: to, description: `Year-end close ${dto.from} to ${dto.to}`, sourceType: 'YEAR_END', sourceId: `${dto.from}..${dto.to}`, isClosing: true, createdBy: userId } });
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      const base = tenant.baseCurrencyCode as string;
      await tx.journalLine.createMany({ data: lines.map(l => ({ tenantId, journalEntryId: entry.id, accountId: l.accountId, description: l.description, debit: D(l.debit), credit: D(l.credit), currencyCode: base, exchangeRateToBase: new Prisma.Decimal(1), baseDebit: D(l.debit), baseCredit: D(l.credit) })) });
      const done = await tx.journalEntry.updateMany({ where: { id: entry.id, tenantId, status: 'DRAFT' }, data: { status: 'POSTED', postedAt: new Date(), postedBy: userId } });
      if (done.count !== 1) throw new ConflictException('The closing journal could not be posted');
      return { id: entry.id, journalNumber: number, from: dto.from, to: dto.to, accounts: lines.length - 1 };
    }, { action: 'YEAR_CLOSED', entityType: 'JournalEntry', entityId: r => r.id, metadata: r => ({ journalNumber: r.journalNumber, from: r.from, to: r.to, accounts: r.accounts }) });
  }
}
