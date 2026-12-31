/**
 * Pure rules for lots: which are usable and in what order they are taken. No database here, so they are easy to test.
 * Quantities are bigint millionths (see micro() in sync-count.parse.ts).
 */
export type LotLike = { id: string; no: string; quality: 'RELEASED' | 'HOLD' | 'REJECTED'; expiryAt: Date | null; receivedAt: Date };

/** Midnight (UTC) at the start of the day of `d`. Expiry dates are whole days. */
export function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** A lot is good through the end of its expiry day. No expiry date means it never expires. */
export function isExpired(lot: Pick<LotLike, 'expiryAt'>, now: Date): boolean {
  return lot.expiryAt !== null && lot.expiryAt.getTime() < startOfUtcDay(now).getTime();
}

/** Released and not expired: the only lots that can be sold, used in production or sent on. */
export function isUsable(lot: Pick<LotLike, 'quality' | 'expiryAt'>, now: Date): boolean {
  return lot.quality === 'RELEASED' && !isExpired(lot, now);
}

/** First expiry, first out: earliest expiry first (no expiry last), then oldest received, then lot number. */
export function fefoCompare(a: LotLike, b: LotLike): number {
  const ax = a.expiryAt ? a.expiryAt.getTime() : Infinity;
  const bx = b.expiryAt ? b.expiryAt.getTime() : Infinity;
  if (ax !== bx) return ax < bx ? -1 : 1;
  if (a.receivedAt.getTime() !== b.receivedAt.getTime()) return a.receivedAt.getTime() < b.receivedAt.getTime() ? -1 : 1;
  return a.no < b.no ? -1 : a.no > b.no ? 1 : 0;
}

/** Takes `qty` from the usable lots in FEFO order. Returns the parts taken and what could not be covered. */
export function allocateFefo<T extends LotLike>(lots: Array<T & { balance: bigint }>, qty: bigint, now: Date): { parts: Array<{ lot: T; qty: bigint }>; short: bigint } {
  const usable = lots.filter((l) => l.balance > 0n && isUsable(l, now)).sort(fefoCompare);
  const parts: Array<{ lot: T; qty: bigint }> = [];
  let left = qty;
  for (const l of usable) {
    if (left <= 0n) break;
    const take = l.balance < left ? l.balance : left;
    parts.push({ lot: l, qty: take });
    left -= take;
  }
  return { parts, short: left };
}

/** Expiry for a new lot: the date given, else received date plus shelf life (whole days). */
export function defaultExpiry(given: Date | null | undefined, receivedAt: Date, shelfLifeDays: number | null | undefined): Date | null {
  if (given) return startOfUtcDay(given);
  if (shelfLifeDays === null || shelfLifeDays === undefined) return null;
  return startOfUtcDay(new Date(receivedAt.getTime() + shelfLifeDays * 86_400_000));
}
