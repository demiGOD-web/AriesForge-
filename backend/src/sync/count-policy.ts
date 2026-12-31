import { fromMicro, micro } from './sync-count.parse';

/** The company's review limits, in money (micro-units, six decimals). 0 means the limit is off. */
export interface CountLimits { smallLimit: bigint; financeLimit: bigint }
export const NO_LIMITS: CountLimits = { smallLimit: 0n, financeLimit: 0n };

export function limitsOf(row: { smallLimit: unknown; financeLimit: unknown } | null | undefined): CountLimits {
  return row ? { smallLimit: micro(row.smallLimit), financeLimit: micro(row.financeLimit) } : NO_LIMITS;
}

/** What a stock difference is worth: |difference| x cost price. null when the product has no cost price. */
export function valueOf(deltaMicro: bigint, cost: unknown): bigint | null {
  if (cost === null || cost === undefined) return null;
  const abs = deltaMicro < 0n ? -deltaMicro : deltaMicro;
  return (abs * micro(cost)) / 1_000_000n;
}

/**
 * small: worth no more than the small limit, so a reviewer can clear it quickly.
 * needsFinance: worth more than the finance limit, or worth an unknown amount (no cost price) while a limit is on.
 * A limit that is switched off (0) never marks anything.
 */
export function judge(l: CountLimits, value: bigint | null): { small: boolean; needsFinance: boolean } {
  return {
    small: l.smallLimit > 0n && value !== null && value <= l.smallLimit,
    needsFinance: l.financeLimit > 0n && (value === null || value > l.financeLimit),
  };
}

export const money = (v: bigint | null): string | null => (v === null ? null : fromMicro(v));
