import { Method } from '../sales/sales-math';

/**
 * What the books say about a closed till session or a goods receipt, worked out as plain sums.
 * Pure: no database, no clock. Amounts are whole millionths (bigint). Every journal made here is in the company's base
 * currency: a sale in another currency is converted at the rate that was fixed when it was rung up.
 */
export const E12 = 1_000_000_000_000n;
export type Role =
  | 'CASH' | 'CARD_CLEARING' | 'TRANSFER_CLEARING' | 'MOBILE_CLEARING' | 'OTHER_CLEARING' | 'CASH_IN_TRANSIT' | 'INVENTORY'
  | 'GOODS_RECEIVED_NOT_INVOICED' | 'SALES_TAX_PAYABLE' | 'SALES_REVENUE' | 'COST_OF_GOODS_SOLD' | 'CASH_OVER_SHORT' | 'TILL_EXPENSE' | 'RETAINED_EARNINGS'
  | 'BANK' | 'ACCOUNTS_RECEIVABLE' | 'ACCOUNTS_PAYABLE' | 'PURCHASE_TAX_RECEIVABLE' | 'STOCK_ADJUSTMENT_EXPENSE' | 'PRODUCTION_OVERHEAD_ABSORBED' | 'PAYROLL_EXPENSE' | 'SALARIES_PAYABLE' | 'PAYROLL_LIABILITIES' | 'FX_GAIN_LOSS' | 'FUEL_EXPENSE' | 'OWNER_FUNDS';
export const METHOD_ROLE: Record<Method, Role> = { CASH: 'CASH', CARD: 'CARD_CLEARING', TRANSFER: 'TRANSFER_CLEARING', MOBILE: 'MOBILE_CLEARING', OTHER: 'OTHER_CLEARING', ACCOUNT: 'ACCOUNTS_RECEIVABLE' };
/** A role has no account yet. The service turns it into a message that says which one to set up. */
export class MissingRole extends Error { constructor(readonly role: Role) { super(`No account is set for ${role}`); } }

export function divRound(a: bigint, b: bigint): bigint { return a < 0n ? -((-a * 2n + b) / (2n * b)) : (a * 2n + b) / (2n * b); }
/** An exchange rate such as "0.0012345" or 1.5 as a whole number with twelve decimals. */
export function rateToE12(v: unknown): bigint {
  const t = (typeof v === 'string' ? v : (v as { toFixed(n: number): string }).toFixed(12)).trim();
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) throw new Error('Not a valid exchange rate');
  return BigInt(m[1]) * E12 + BigInt((m[2] ?? '').slice(0, 12).padEnd(12, '0'));
}
export function toBase(amount: bigint, fxE12: bigint): bigint { return divRound(amount * fxE12, E12); }
/** quantity (millionths) times a unit amount (millionths), in millionths. */
export function times(qty: bigint, unit: bigint): bigint { return divRound(qty * unit, 1_000_000n); }

export type SessionFacts = {
  sales: Array<{
    fxE12: bigint;
    payments: Array<{ method: Method; amount: bigint }>;
    lines: Array<{ net: bigint; tax: bigint; quantity: bigint; unitCost: bigint | null }>;
  }>;
  returns: Array<{
    fxE12: bigint;
    refundMethod: Method;
    lines: Array<{ amount: bigint; lineTotal: bigint; lineTax: bigint; quantity: bigint; unitCost: bigint | null; restock: boolean }>;
  }>;
  /** The rate for amounts that are not tied to a sale (counts and cash movements). */
  sessionFxE12: bigint;
  counts: Array<{ method: Method; difference: bigint }>;
  movements: Array<{ kind: 'PAID_IN' | 'PAID_OUT' | 'DROP'; amount: bigint }>;
};
export type PlannedLine = { accountId: string; debit: bigint; credit: bigint; description: string };
export type Plan = { lines: PlannedLine[]; total: bigint; sold: bigint; refunded: bigint; lessCost: number; rounding: bigint };

class Ledger {
  private net = new Map<string, bigint>();
  private note = new Map<string, string>();
  constructor(private readonly accounts: Partial<Record<Role, string>>) {}
  id(role: Role): string { const a = this.accounts[role]; if (!a) throw new MissingRole(role); return a; }
  add(role: Role, debit: bigint, credit: bigint, description: string) {
    const id = this.id(role);
    this.net.set(id, (this.net.get(id) ?? 0n) + debit - credit);
    if (!this.note.has(id)) this.note.set(id, description);
  }
  total(): bigint { let t = 0n; for (const v of this.net.values()) t += v; return t; }
  lines(): PlannedLine[] {
    const out: PlannedLine[] = [];
    for (const [accountId, v] of this.net) if (v !== 0n) out.push({ accountId, debit: v > 0n ? v : 0n, credit: v < 0n ? -v : 0n, description: this.note.get(accountId) ?? '' });
    return out;
  }
}

/** One journal for one closed till session: what was sold, what was handed back, what the drawer was out by, and cash in and out. */
export function planSession(f: SessionFacts, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  let sold = 0n, refunded = 0n, lessCost = 0;
  for (const s of f.sales) {
    for (const p of s.payments) l.add(METHOD_ROLE[p.method], toBase(p.amount, s.fxE12), 0n, p.method === 'ACCOUNT' ? 'Sold on account' : 'Takings');
    for (const x of s.lines) {
      const net = toBase(x.net, s.fxE12), tax = toBase(x.tax, s.fxE12);
      sold += net + tax;
      l.add('SALES_REVENUE', 0n, net, 'Sales');
      if (tax > 0n) l.add('SALES_TAX_PAYABLE', 0n, tax, 'Sales tax collected');
      if (x.unitCost === null) lessCost++;
      else { const c = times(x.quantity, x.unitCost); if (c > 0n) { l.add('COST_OF_GOODS_SOLD', c, 0n, 'Cost of goods sold'); l.add('INVENTORY', 0n, c, 'Stock sold'); } }
    }
  }
  for (const r of f.returns) {
    let total = 0n;
    for (const x of r.lines) {
      const tax = x.lineTotal === 0n ? 0n : divRound(x.amount * x.lineTax, x.lineTotal);
      const net = x.amount - tax;
      l.add('SALES_REVENUE', toBase(net, r.fxE12), 0n, 'Sales');
      if (tax > 0n) l.add('SALES_TAX_PAYABLE', toBase(tax, r.fxE12), 0n, 'Sales tax collected');
      total += toBase(net, r.fxE12) + toBase(tax, r.fxE12);
      if (x.restock && x.unitCost !== null) { const c = times(x.quantity, x.unitCost); if (c > 0n) { l.add('INVENTORY', c, 0n, 'Stock sold'); l.add('COST_OF_GOODS_SOLD', 0n, c, 'Cost of goods sold'); } }
    }
    refunded += total;
    l.add(METHOD_ROLE[r.refundMethod], 0n, total, r.refundMethod === 'ACCOUNT' ? 'Credited to the customer account' : 'Takings');
  }
  for (const c of f.counts) {
    if (c.difference === 0n) continue;
    const d = toBase(c.difference, f.sessionFxE12);
    l.add(METHOD_ROLE[c.method], d, 0n, 'Takings');
    l.add('CASH_OVER_SHORT', 0n, d, 'Cash over and short');
  }
  for (const m of f.movements) {
    const a = toBase(m.amount, f.sessionFxE12);
    if (m.kind === 'PAID_IN') { l.add('CASH', a, 0n, 'Takings'); l.add('CASH_IN_TRANSIT', 0n, a, 'Cash on its way to the bank'); }
    else if (m.kind === 'DROP') { l.add('CASH_IN_TRANSIT', a, 0n, 'Cash on its way to the bank'); l.add('CASH', 0n, a, 'Takings'); }
    else { l.add('TILL_EXPENSE', a, 0n, 'Paid out of the till'); l.add('CASH', 0n, a, 'Takings'); }
  }
  // Converting each piece on its own can leave a few millionths. They go to sales revenue and are reported.
  const rounding = l.total();
  if (rounding !== 0n) l.add('SALES_REVENUE', 0n, rounding, 'Sales');
  return { lines: l.lines(), total: l.lines().reduce((a, x) => a + x.debit, 0n), sold, refunded, lessCost, rounding };
}

/** One journal for one goods receipt: stock in, owed to the supplier but not yet invoiced. Costs are already in base currency. */
export function planReceipt(lines: Array<{ quantity: bigint; unitCost: bigint }>, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  let value = 0n;
  for (const x of lines) value += times(x.quantity, x.unitCost);
  if (value > 0n) { l.add('INVENTORY', value, 0n, 'Stock received'); l.add('GOODS_RECEIVED_NOT_INVOICED', 0n, value, 'Received, not yet invoiced'); }
  return { lines: l.lines(), total: value, sold: 0n, refunded: 0n, lessCost: 0, rounding: 0n };
}

const done = (l: Ledger, extra: Partial<Plan> = {}): Plan => { const lines = l.lines(); return { lines, total: lines.reduce((a, x) => a + x.debit, 0n), sold: 0n, refunded: 0n, lessCost: 0, rounding: 0n, ...extra }; };

/** An approved supplier invoice: what we owe, against goods received not invoiced and the tax we can recover. Any rounding goes to the goods line. */
export function planSupplierInvoice(i: { subtotalBase: bigint; taxBase: bigint; totalBase: bigint }, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (i.totalBase <= 0n) return done(l);
  const goods = i.totalBase - i.taxBase;
  l.add('GOODS_RECEIVED_NOT_INVOICED', goods, 0n, 'Goods billed by the supplier');
  if (i.taxBase > 0n) l.add('PURCHASE_TAX_RECEIVABLE', i.taxBase, 0n, 'Tax on purchases');
  l.add('ACCOUNTS_PAYABLE', 0n, i.totalBase, 'Owed to the supplier');
  return done(l, { rounding: goods - i.subtotalBase });
}

/** A payment to a supplier. The invoice is cleared at the rate it was booked at; the difference to what really left the bank is an exchange gain or loss. */
export function planSupplierPayment(p: { amount: bigint; invoiceFxE12: bigint; baseAmount: bigint }, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  const owed = toBase(p.amount, p.invoiceFxE12);
  l.add('ACCOUNTS_PAYABLE', owed, 0n, 'Paid to the supplier');
  l.add('BANK', 0n, p.baseAmount, 'Paid to the supplier');
  const diff = p.baseAmount - owed;
  if (diff > 0n) l.add('FX_GAIN_LOSS', diff, 0n, 'Exchange difference'); else if (diff < 0n) l.add('FX_GAIN_LOSS', 0n, -diff, 'Exchange difference');
  return done(l);
}

/** An approved payroll run: the cost, what is owed to staff, and what is owed to others (deductions held and employer contributions). */
export function planPayroll(r: { earnings: bigint; deductions: bigint; employer: bigint }, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  l.add('PAYROLL_EXPENSE', r.earnings + r.employer, 0n, 'Payroll cost');
  l.add('SALARIES_PAYABLE', 0n, r.earnings - r.deductions, 'Net pay owed to staff');
  if (r.deductions + r.employer > 0n) l.add('PAYROLL_LIABILITIES', 0n, r.deductions + r.employer, 'Deductions and contributions owed');
  return done(l);
}
export function planPayrollPayment(net: bigint, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (net > 0n) { l.add('SALARIES_PAYABLE', net, 0n, 'Net pay paid'); l.add('BANK', 0n, net, 'Net pay paid'); }
  return done(l);
}

/** Stock written off (a loss) or found (a gain), valued at the cost recorded on the movement. */
export function planStockValue(value: bigint, kind: 'LOSS' | 'GAIN', accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (value > 0n) {
    if (kind === 'LOSS') { l.add('STOCK_ADJUSTMENT_EXPENSE', value, 0n, 'Stock written off'); l.add('INVENTORY', 0n, value, 'Stock written off'); }
    else { l.add('INVENTORY', value, 0n, 'Stock found'); l.add('STOCK_ADJUSTMENT_EXPENSE', 0n, value, 'Stock found'); }
  }
  return done(l);
}

/** Overhead (labour and other cost) added to the cost of what was made. Material cost needs no entry: it moves inside the one inventory account. */
export function planOverhead(amount: bigint, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (amount > 0n) { l.add('INVENTORY', amount, 0n, 'Production cost added'); l.add('PRODUCTION_OVERHEAD_ABSORBED', 0n, amount, 'Production cost added'); }
  return done(l);
}

/** Where the money for a fuel purchase came from, as recorded on the entry. */
export const FUEL_PAID_WITH: Record<string, Role> = { cash: 'CASH', bank: 'BANK', owner: 'OWNER_FUNDS' };
export function planFuel(amount: bigint, paidWith: Role, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (amount > 0n) { l.add('FUEL_EXPENSE', amount, 0n, 'Fuel and transport'); l.add(paidWith, 0n, amount, 'Fuel and transport'); }
  return done(l);
}

/** Reversal lines: every debit becomes a credit and the other way round. */
export function swapLines<T extends { debit: bigint; credit: bigint }>(lines: T[]): T[] { return lines.map(x => ({ ...x, debit: x.credit, credit: x.debit })); }

/** Year-end close: move the profit-and-loss balances to retained earnings. Balances are debit minus credit. */
export function planClose(balances: Array<{ accountId: string; net: bigint }>, retainedEarningsId: string): PlannedLine[] {
  const out: PlannedLine[] = []; let sum = 0n;
  for (const b of balances) { if (b.net === 0n) continue; sum += b.net; out.push({ accountId: b.accountId, debit: b.net < 0n ? -b.net : 0n, credit: b.net > 0n ? b.net : 0n, description: 'Year-end close' }); }
  if (sum !== 0n) out.push({ accountId: retainedEarningsId, debit: sum > 0n ? sum : 0n, credit: sum < 0n ? -sum : 0n, description: sum < 0n ? 'Profit for the period' : 'Loss for the period' });
  return out;
}

/** Money received from a customer towards their account: into cash, the bank or a clearing account, and off what they owe. A transfer goes straight to the bank. */
export function planCustomerPayment(p: { method: Method; amount: bigint }, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (p.amount <= 0n) return done(l);
  l.add(p.method === 'TRANSFER' ? 'BANK' : METHOD_ROLE[p.method], p.amount, 0n, 'Received from the customer');
  l.add('ACCOUNTS_RECEIVABLE', 0n, p.amount, 'Paid by the customer');
  return done(l);
}

export function planInvoice(i: { net: bigint; tax: bigint }, accounts: Partial<Record<Role, string>>): Plan {
  const l = new Ledger(accounts);
  if (i.net + i.tax <= 0n) return done(l);
  l.add('ACCOUNTS_RECEIVABLE', i.net + i.tax, 0n, 'Invoiced to the customer');
  l.add('SALES_REVENUE', 0n, i.net, 'Sales');
  if (i.tax > 0n) l.add('SALES_TAX_PAYABLE', 0n, i.tax, 'Sales tax charged');
  return done(l);
}
