import { fromMicro } from '../sync/sync-count.parse';

/**
 * The money rules of the till, in whole millionths (bigint) so nothing is lost to floating point.
 * Everything here is pure: no database, no clock. The service looks things up and this file does the sums.
 *
 * Rounding: every amount that a customer sees (a line, its tax, a refund) is rounded half-up to the currency's own
 * decimal places, line by line. The totals are the sums of those rounded lines, so a printed receipt always adds up.
 */
export const SCALE = 1_000_000n;
/** 100 percent, when a percentage is held as a whole number with eight decimals (7.5 percent is 750_000_000). */
const HUNDRED_PERCENT = 10_000_000_000n;

export type Method = 'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER' | 'ACCOUNT';
/** The methods whose money is in the drawer or the terminal, and so is counted when a session closes. ACCOUNT is a debt, not money: it is never counted. */
export const METHODS: Method[] = ['CASH', 'CARD', 'TRANSFER', 'MOBILE', 'OTHER'];

/** A rule of the till was broken. The service turns it into a 400 with this message. */
export class MoneyError extends Error {}

export function show(n: bigint, dp: number): string {
  const [i, f = ''] = fromMicro(n).split('.');
  return dp > 0 ? `${i}.${f.slice(0, dp)}` : i;
}

/** a / b rounded half-up, for a >= 0 and b > 0. */
function divRound(a: bigint, b: bigint): bigint {
  return (a * 2n + b) / (2n * b);
}

/** Rounds an amount in millionths to the currency's decimal places (0 to 6), half-up. */
export function roundTo(v: bigint, dp: number): bigint {
  const places = Math.min(6, Math.max(0, dp));
  const unit = 10n ** BigInt(6 - places);
  if (unit === 1n) return v;
  return v < 0n ? -(divRound(-v, unit) * unit) : divRound(v, unit) * unit;
}

export type LineInput = {
  quantity: bigint;
  unitPrice: bigint;
  /** Basis points: 1000 is 10 percent. */
  discountBp: bigint;
  /** Tax rate in percent with eight decimals as a whole number: 7.5 percent is 750_000_000. */
  taxPercentE8: bigint;
  /** True when the unit price already contains the tax. */
  inclusive: boolean;
  dp: number;
};
export type LinePrice = { gross: bigint; discount: bigint; net: bigint; tax: bigint; total: bigint };

export function priceLine(i: LineInput): LinePrice {
  if (i.quantity <= 0n) throw new MoneyError('Quantity must be greater than zero');
  if (i.unitPrice < 0n) throw new MoneyError('A price cannot be negative');
  if (i.discountBp < 0n || i.discountBp > 10_000n) throw new MoneyError('A discount is between 0 and 100 percent');
  if (i.taxPercentE8 < 0n) throw new MoneyError('A tax rate cannot be negative');
  const gross = roundTo(divRound(i.quantity * i.unitPrice, SCALE), i.dp);
  const discount = roundTo(divRound(gross * i.discountBp, 10_000n), i.dp);
  const base = gross - discount;
  if (i.inclusive) {
    const net = roundTo(divRound(base * HUNDRED_PERCENT, HUNDRED_PERCENT + i.taxPercentE8), i.dp);
    return { gross, discount, net, tax: base - net, total: base };
  }
  const tax = roundTo(divRound(base * i.taxPercentE8, HUNDRED_PERCENT), i.dp);
  return { gross, discount, net: base, tax, total: base + tax };
}

/** A percentage such as 7.5 or "7.50000000" as a whole number with eight decimals. */
export function percentToE8(v: unknown): bigint {
  const t = (typeof v === 'string' ? v : (v as { toFixed(n: number): string }).toFixed(8)).trim();
  const m = /^(\d+)(?:\.(\d{0,8})\d*)?$/.exec(t);
  if (!m) throw new MoneyError('Not a valid percentage');
  return BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? '').padEnd(8, '0'));
}

/** True when the amount is a whole number of the currency's smallest units (for example whole cents). */
export function isWholeUnits(v: bigint, dp: number): boolean {
  return v % 10n ** BigInt(6 - Math.min(6, Math.max(0, dp))) === 0n;
}

export type PaymentIn = { method: Method; amount: bigint; reference?: string | null };
export type PaymentOut = { method: Method; amount: bigint; tendered: bigint; reference: string | null };

/**
 * Works out how a sale is paid. Cards, transfers and mobile payments are for exact amounts; cash is what the customer hands over,
 * and only cash can come back as change. At most one payment per method. The result's amounts add up to the total exactly.
 */
export function settle(total: bigint, payments: PaymentIn[], dp: number): { payments: PaymentOut[]; change: bigint } {
  const unit = 10n ** BigInt(6 - Math.min(6, Math.max(0, dp)));
  const seen = new Set<Method>();
  let nonCash = 0n;
  let cash = 0n;
  let cashRef: string | null = null;
  for (const p of payments) {
    if (p.amount <= 0n) throw new MoneyError('Each payment must be above zero');
    if (p.amount % unit !== 0n) throw new MoneyError(`A payment cannot be smaller than the currency's smallest unit (${show(unit, dp)})`);
    if (seen.has(p.method)) throw new MoneyError(`Enter ${p.method.toLowerCase()} once: add the amounts together`);
    seen.add(p.method);
    if (p.method === 'CASH') { cash = p.amount; cashRef = p.reference ?? null; } else nonCash += p.amount;
  }
  if (total === 0n && payments.length) throw new MoneyError('Nothing is due on this sale, so there is nothing to pay');
  if (nonCash > total) throw new MoneyError('Card, transfer and mobile payments cannot be more than the amount due; only cash can be handed back');
  const cashDue = total - nonCash;
  if (cashDue > 0n && cash < cashDue) throw new MoneyError(`Payment is short by ${show(cashDue - cash, dp)}`);
  if (cashDue === 0n && cash > 0n) throw new MoneyError('The other payments already cover the sale, so no cash is needed');
  const out: PaymentOut[] = [];
  for (const p of payments) {
    if (p.method === 'CASH') out.push({ method: 'CASH', amount: cashDue, tendered: cash, reference: cashRef });
    else out.push({ method: p.method, amount: p.amount, tendered: p.amount, reference: p.reference ?? null });
  }
  return { payments: out, change: cash - cashDue };
}

/**
 * Money to pay back for returning `qty` of a sale line. The last unit takes whatever is left of the line, so
 * returning a line in several parts never pays back a cent more or less than it cost.
 */
export function refundForLine(a: { lineTotal: bigint; lineQty: bigint; returnedQty: bigint; refundedAmount: bigint; qty: bigint; dp: number }): bigint {
  const remaining = a.lineQty - a.returnedQty;
  if (a.qty <= 0n) throw new MoneyError('Quantity must be greater than zero');
  if (a.qty > remaining) throw new MoneyError(`Only ${show(remaining, 6).replace(/\.?0+$/, '')} of this line can still be returned`);
  const left = a.lineTotal - a.refundedAmount;
  if (a.qty === remaining) return left;
  const part = roundTo(divRound(a.lineTotal * a.qty, a.lineQty), a.dp);
  return part > left ? left : part;
}

export type Expectation = { openingFloat: bigint; payments: Array<{ method: Method; amount: bigint }>; refunds: Array<{ method: Method; amount: bigint }>; movements: Array<{ kind: 'PAID_IN' | 'PAID_OUT' | 'DROP'; amount: bigint }> };

/**
 * What the books say should be there at the end of a session, per payment method.
 * Cash: the opening float, plus cash sales (net of the change handed back), minus cash refunds, plus cash paid in,
 * minus cash paid out and cash dropped into the safe. Other methods: sales minus refunds.
 * `active` lists the methods that were used, which are the ones that must be counted when the session closes (cash always).
 */
export function expectedByMethod(e: Expectation): { expected: Record<Method, bigint>; active: Method[] } {
  const expected = { CASH: e.openingFloat, CARD: 0n, TRANSFER: 0n, MOBILE: 0n, OTHER: 0n, ACCOUNT: 0n } as Record<Method, bigint>;
  const used = new Set<Method>(['CASH']);
  for (const p of e.payments) { expected[p.method] += p.amount; used.add(p.method); }
  for (const r of e.refunds) { expected[r.method] -= r.amount; used.add(r.method); }
  for (const m of e.movements) expected.CASH += m.kind === 'PAID_IN' ? m.amount : -m.amount;
  return { expected, active: METHODS.filter((m) => used.has(m)) };
}

/**
 * True when the text contains something that looks like a payment card number (13 to 19 digits that pass the Luhn check).
 * Payment references are free text typed at the till; a card number must never be stored in them.
 */
export function looksLikeCardNumber(text: string): boolean {
  const runs = text.replace(/[\s-]/g, '').match(/\d{13,}/g) ?? [];
  for (const run of runs) {
    for (let len = 13; len <= Math.min(19, run.length); len++) {
      for (let start = 0; start + len <= run.length; start++) if (luhn(run.slice(start, start + len))) return true;
    }
  }
  return false;
}

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}
