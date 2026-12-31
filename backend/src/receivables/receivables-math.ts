/**
 * Sums for customer accounts, in whole millionths (bigint). Pure: no database, no clock.
 */
export type Charge = { at: Date; amount: bigint };
export const BUCKETS = ['current', 'days31to60', 'days61to90', 'over90'] as const;
export type Ageing = Record<(typeof BUCKETS)[number], bigint>;
const DAY = 86_400_000;

/**
 * Splits what a customer owes by how old it is. Payments and credits clear the oldest sales first, so what is still owed
 * is made of the newest sales: walk back from the latest sale until the balance is used up. Age counts from the day of the sale:
 * up to 30 days is current.
 */
export function ageing(charges: Charge[], balance: bigint, asOf: Date): Ageing {
  const out: Ageing = { current: 0n, days31to60: 0n, days61to90: 0n, over90: 0n };
  let left = balance;
  for (const c of [...charges].sort((a, b) => b.at.getTime() - a.at.getTime())) {
    if (left <= 0n) break;
    const part = c.amount < left ? c.amount : left;
    left -= part;
    const days = Math.floor((asOf.getTime() - c.at.getTime()) / DAY);
    if (days <= 30) out.current += part; else if (days <= 60) out.days31to60 += part; else if (days <= 90) out.days61to90 += part; else out.over90 += part;
  }
  // Anything left is owed with no sale behind it (it cannot happen through the till); show it as the oldest.
  if (left > 0n) out.over90 += left;
  return out;
}

export type Entry = { at: Date; kind: 'SALE' | 'CREDIT_NOTE' | 'PAYMENT' | 'PAYMENT_VOIDED'; ref: string; amount: bigint; id: string };

/** Puts entries in date order (ties: sales and voids first, then credits, so a day never shows a payment before the debt) and adds the running balance. Sales and voids add to what is owed; credit notes and payments take it off. */
export function runningStatement(entries: Entry[], opening = 0n): Array<Entry & { debit: bigint; credit: bigint; balance: bigint }> {
  const rank = (k: Entry['kind']) => (k === 'SALE' || k === 'PAYMENT_VOIDED' ? 0 : 1);
  let bal = opening;
  return [...entries].sort((a, b) => a.at.getTime() - b.at.getTime() || rank(a.kind) - rank(b.kind) || a.id.localeCompare(b.id)).map((e) => {
    const debit = rank(e.kind) === 0 ? e.amount : 0n;
    const credit = rank(e.kind) === 1 ? e.amount : 0n;
    bal += debit - credit;
    return { ...e, debit, credit, balance: bal };
  });
}
