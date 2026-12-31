import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dayText, parseDay } from '../accounting/accounting-setup.service';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { reconcile } from './bank-math';
import { journalsOnAccount } from './banking.service';
import { ReconcileQueryDto } from './dto/banking.dto';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;

/** Checks a bank statement against the books for one date, and records it when it agrees. */
@Injectable()
export class BankReconciliationService {
  constructor(private readonly db: TenantPrismaService) {}

  private async work(tx: any, tenantId: string, bankAccountId: string, q: ReconcileQueryDto) {
    const bank = await tx.bankAccount.findFirst({ where: { tenantId, id: bankAccountId } });
    if (!bank) throw new NotFoundException('Bank account not found');
    if (!bank.accountId) throw new BadRequestException('The bank account has no ledger account');
    const date = parseDay(q.statementDate), end = new Date(date.getTime() + DAY_MS);
    const first = await tx.bankTransaction.findFirst({ where: { tenantId, bankAccountId }, orderBy: { transactionDate: 'asc' }, select: { transactionDate: true } });
    const since = q.since ? parseDay(q.since) : first ? new Date(Date.UTC(first.transactionDate.getUTCFullYear(), first.transactionDate.getUTCMonth(), first.transactionDate.getUTCDate())) : date;
    const journals = await journalsOnAccount(tx, tenantId, bank.accountId, { to: end });
    const txns = await tx.bankTransaction.findMany({ where: { tenantId, bankAccountId, status: { in: ['MATCHED', 'RECONCILED'] }, transactionDate: { lt: end }, matchedJournalEntryId: { not: null } }, select: { matchedJournalEntryId: true, transactionDate: true, amount: true } });
    const allJournals = await journalsOnAccount(tx, tenantId, bank.accountId, {});
    const at = new Map(allJournals.map(j => [j.id, j.at]));
    const r = reconcile({
      statementBalance: micro(q.statementBalance.toFixed(6)), endOfDay: end.getTime() - 1, since: since.getTime(), journals,
      matched: txns.map((t: any) => ({ journalId: t.matchedJournalEntryId, txnAt: t.transactionDate.getTime(), amount: micro(t.amount), journalAt: at.get(t.matchedJournalEntryId) ?? 0 })),
    });
    const unmatched = await tx.bankTransaction.findMany({ where: { tenantId, bankAccountId, status: 'UNMATCHED', transactionDate: { lt: end } }, orderBy: { transactionDate: 'asc' }, select: { id: true, transactionDate: true, description: true, amount: true }, take: 500 });
    const entries = await tx.journalEntry.findMany({ where: { tenantId, id: { in: [...r.outstanding.map(j => j.id), ...r.bookedLater.map(m => m.journalId)] } }, select: { id: true, journalNumber: true, description: true } });
    const label = new Map<string, any>(entries.map((e: any) => [e.id, e]));
    return {
      bank, statementDate: q.statementDate, since: dayText(since), r, unmatched,
      view: {
        statementDate: q.statementDate, since: dayText(since), statementBalance: fromMicro(micro(q.statementBalance.toFixed(6))),
        bookBalance: fromMicro(r.bookBalance),
        outstandingInBooks: r.outstanding.map(j => ({ journalNumber: label.get(j.id)?.journalNumber, description: label.get(j.id)?.description, date: dayText(new Date(j.at)), amount: fromMicro(j.net) })),
        bankItemsBookedLater: r.bookedLater.map(m => ({ journalNumber: label.get(m.journalId)?.journalNumber, amount: fromMicro(m.amount) })),
        outstandingNet: fromMicro(r.outstandingNet), expectedStatement: fromMicro(r.expectedStatement), difference: fromMicro(r.difference),
        unmatchedStatementLines: unmatched.map((u: any) => ({ id: u.id, date: dayText(u.transactionDate), description: u.description, amount: u.amount.toString() })),
        balanced: r.difference === 0n && unmatched.length === 0,
      },
    };
  }

  /** What the reconciliation would look like for this statement, without recording anything. */
  preview(tenantId: string, bankAccountId: string, q: ReconcileQueryDto) {
    return this.db.run(tenantId, async tx => (await this.work(tx, tenantId, bankAccountId, q)).view);
  }

  record(tenantId: string, userId: string, bankAccountId: string, q: ReconcileQueryDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const w = await this.work(tx, tenantId, bankAccountId, q);
      if (!w.view.balanced) throw new ConflictException({ message: 'The statement does not agree with the books yet', report: w.view });
      const date = parseDay(q.statementDate);
      const last = await tx.bankReconciliation.findFirst({ where: { tenantId, bankAccountId }, orderBy: { statementDate: 'desc' }, select: { statementDate: true } });
      if (last && date.getTime() <= last.statementDate.getTime()) throw new BadRequestException(`This bank account was already reconciled through ${dayText(last.statementDate)}`);
      const rec = await tx.bankReconciliation.create({ data: { tenantId, bankAccountId, statementDate: date, statementBalance: D(w.r.expectedStatement), bookBalance: D(w.r.bookBalance), outstandingNet: D(w.r.outstandingNet), since: parseDay(w.since), createdBy: userId } });
      const cleared = await tx.bankTransaction.updateMany({ where: { tenantId, bankAccountId, status: { in: ['MATCHED', 'IGNORED'] }, transactionDate: { lt: new Date(date.getTime() + DAY_MS) } }, data: { status: 'RECONCILED', reconciliationId: rec.id, reconciledAt: new Date() } });
      return { id: rec.id, statementDate: q.statementDate, linesReconciled: cleared.count, statementBalance: fromMicro(w.r.expectedStatement) };
    }, { action: 'BANK_RECONCILED', entityType: 'BankReconciliation', entityId: r => r.id, metadata: r => ({ statementDate: r.statementDate, linesReconciled: r.linesReconciled, statementBalance: r.statementBalance }) });
  }

  history(tenantId: string, bankAccountId: string) {
    return this.db.run(tenantId, tx => tx.bankReconciliation.findMany({ where: { tenantId, bankAccountId }, orderBy: { statementDate: 'desc' }, take: 100 }));
  }
}
