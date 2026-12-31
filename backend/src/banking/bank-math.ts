/**
 * Bank reconciliation as plain sums. Amounts are whole millionths (bigint); deposits are positive, withdrawals negative,
 * the same sign the ledger account has (debit minus credit). No database, no clock.
 */
export type LedgerJournal = { id: string; at: number; net: bigint };
export type MatchedLine = { journalId: string; txnAt: number; amount: bigint; journalAt: number };
export type Reconciliation = {
  bookBalance: bigint;
  outstanding: LedgerJournal[];
  bookedLater: MatchedLine[];
  /** Outstanding ledger items, less bank items the books record only after the statement date. */
  outstandingNet: bigint;
  expectedStatement: bigint;
  difference: bigint;
};

/**
 * `journals` are all journals that moved the account up to the statement date. Those dated before `since` are the opening position and count as cleared.
 * A journal counts as cleared when a statement line is matched to it and that line is dated on or before the statement date; otherwise the bank has not shown it yet.
 * `matched` are matched or reconciled lines on or before the statement date; one whose journal is dated after the statement date is a bank item the books record later.
 */
export function reconcile(i: { statementBalance: bigint; endOfDay: number; since: number; journals: LedgerJournal[]; matched: MatchedLine[] }): Reconciliation {
  const bookBalance = i.journals.reduce((a, j) => a + j.net, 0n);
  const clearedBy = new Map<string, number>();
  for (const m of i.matched) clearedBy.set(m.journalId, m.txnAt);
  const outstanding = i.journals.filter(j => j.net !== 0n && j.at >= i.since && !(clearedBy.has(j.id) && (clearedBy.get(j.id) as number) <= i.endOfDay));
  const bookedLater = i.matched.filter(m => m.txnAt <= i.endOfDay && m.journalAt > i.endOfDay);
  const outstandingNet = outstanding.reduce((a, j) => a + j.net, 0n) - bookedLater.reduce((a, m) => a + m.amount, 0n);
  const expectedStatement = bookBalance - outstandingNet;
  return { bookBalance, outstanding, bookedLater, outstandingNet, expectedStatement, difference: i.statementBalance - expectedStatement };
}

/** A statement line is a likely match for a journal when the amounts are equal; nearer dates come first. */
export function rankCandidates(amount: bigint, txnAt: number, journals: LedgerJournal[], windowDays = 14): LedgerJournal[] {
  const win = windowDays * 86_400_000;
  return journals.filter(j => j.net === amount && Math.abs(j.at - txnAt) <= win).sort((a, b) => Math.abs(a.at - txnAt) - Math.abs(b.at - txnAt));
}
