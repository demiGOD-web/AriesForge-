import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { dayText, parseDay } from './accounting-setup.service';
import { COUNTED } from './ledger.service';
import { ReportQueryDto } from './dto/accounting-books.dto';

const DAY_MS = 86_400_000;
type Row = { id: string; code: string; name: string; type: string; net: bigint };

/** Reports read posted journals only, in the company's base currency. A reversed journal and its reversal both count, so they cancel. */
@Injectable()
export class AccountingReportsService {
  constructor(private readonly db: TenantPrismaService) {}

  private async balances(tx: any, tenantId: string, q: { from?: Date; to?: Date; branchId?: string; includeClosing: boolean; types?: string[] }): Promise<Row[]> {
    const date: any = {};
    if (q.from) date.gte = q.from;
    if (q.to) date.lt = new Date(q.to.getTime() + DAY_MS);
    const je: any = { tenantId, status: { in: [...COUNTED] } };
    if (Object.keys(date).length) je.transactionDate = date;
    if (q.branchId) je.branchId = q.branchId;
    if (!q.includeClosing) je.isClosing = false;
    const where: any = { tenantId, journalEntry: je };
    if (q.types) where.account = { type: { in: q.types } };
    const groups = await tx.journalLine.groupBy({ by: ['accountId'], where, _sum: { baseDebit: true, baseCredit: true } });
    const accounts = await tx.account.findMany({ where: { tenantId, id: { in: groups.map((g: any) => g.accountId) } }, select: { id: true, code: true, name: true, type: true } });
    const byId = new Map<string, any>(accounts.map((a: any) => [a.id, a]));
    return groups.map((g: any) => { const a = byId.get(g.accountId); return { id: a.id, code: a.code, name: a.name, type: a.type, net: micro(g._sum.baseDebit ?? 0) - micro(g._sum.baseCredit ?? 0) }; }).sort((a: Row, b: Row) => a.code.localeCompare(b.code));
  }
  private ensure(q: ReportQueryDto) { if (q.from && q.to && q.to < q.from) throw new BadRequestException('The end date is before the start date'); }

  trialBalance(tenantId: string, q: ReportQueryDto) {
    this.ensure(q);
    const asOf = q.asOf ?? q.to;
    return this.db.run(tenantId, async tx => {
      const rows = await this.balances(tx, tenantId, { from: q.from ? parseDay(q.from) : undefined, to: asOf ? parseDay(asOf) : undefined, branchId: q.branchId, includeClosing: true });
      let debit = 0n, credit = 0n;
      const accounts = rows.map(r => { const d = r.net > 0n ? r.net : 0n, c = r.net < 0n ? -r.net : 0n; debit += d; credit += c; return { code: r.code, name: r.name, type: r.type, debit: fromMicro(d), credit: fromMicro(c) }; });
      return { asOf: asOf ?? null, accounts, totalDebit: fromMicro(debit), totalCredit: fromMicro(credit), balanced: debit === credit };
    });
  }

  profitAndLoss(tenantId: string, q: ReportQueryDto) {
    this.ensure(q);
    return this.db.run(tenantId, async tx => {
      const rows = await this.balances(tx, tenantId, { from: q.from ? parseDay(q.from) : undefined, to: q.to ? parseDay(q.to) : undefined, branchId: q.branchId, includeClosing: false, types: ['REVENUE', 'EXPENSE'] });
      const revenue = rows.filter(r => r.type === 'REVENUE'), expenses = rows.filter(r => r.type === 'EXPENSE');
      const rev = revenue.reduce((a, r) => a - r.net, 0n), exp = expenses.reduce((a, r) => a + r.net, 0n);
      return {
        from: q.from ?? null, to: q.to ?? null,
        revenue: revenue.map(r => ({ code: r.code, name: r.name, amount: fromMicro(-r.net) })), totalRevenue: fromMicro(rev),
        expenses: expenses.map(r => ({ code: r.code, name: r.name, amount: fromMicro(r.net) })), totalExpenses: fromMicro(exp),
        profit: fromMicro(rev - exp),
      };
    });
  }

  /** What the bakery used against what the recipe said, valued at the cost recorded on each run. Read-only: the cost of the goods made already includes what was really used. */
  productionVariances(tenantId: string, q: ReportQueryDto) {
    this.ensure(q);
    return this.db.run(tenantId, async tx => {
      const at: any = {};
      if (q.from) at.gte = parseDay(q.from);
      if (q.to) at.lt = new Date(parseDay(q.to).getTime() + DAY_MS);
      const runs = await tx.productionRun.findMany({ where: { tenantId, ...(Object.keys(at).length ? { producedAt: at } : {}) }, include: { lines: { include: { material: { select: { name: true, sku: true } } } }, product: { select: { name: true } } }, orderBy: { producedAt: 'desc' }, take: 500 });
      const byMaterial = new Map<string, { name: string; sku: string; planned: bigint; actual: bigint; value: bigint }>();
      let total = 0n;
      const out = runs.map((r: any) => {
        let runValue = 0n;
        for (const l of r.lines) {
          const planned = micro(l.plannedQty), actual = micro(l.actualQty), value = ((actual - planned) * micro(l.unitCost)) / 1_000_000n;
          runValue += value;
          const m = byMaterial.get(l.materialId) ?? { name: l.material.name, sku: l.material.sku, planned: 0n, actual: 0n, value: 0n };
          m.planned += planned; m.actual += actual; m.value += value; byMaterial.set(l.materialId, m);
        }
        total += runValue;
        return { run: r.no, product: r.product.name, producedAt: r.producedAt, varianceValue: fromMicro(runValue) };
      });
      return { from: q.from ?? null, to: q.to ?? null, runs: out, materials: [...byMaterial.values()].map(m => ({ sku: m.sku, name: m.name, planned: fromMicro(m.planned), actual: fromMicro(m.actual), varianceQty: fromMicro(m.actual - m.planned), varianceValue: fromMicro(m.value) })), totalVarianceValue: fromMicro(total), note: 'Positive means more was used than the recipe said.' };
    });
  }

  balanceSheet(tenantId: string, q: ReportQueryDto) {
    const asOf = q.asOf ?? q.to ?? dayText(new Date());
    return this.db.run(tenantId, async tx => {
      const rows = await this.balances(tx, tenantId, { to: parseDay(asOf), branchId: q.branchId, includeClosing: true });
      const pick = (t: string, sign: bigint) => rows.filter(r => r.type === t).map(r => ({ code: r.code, name: r.name, amount: r.net * sign }));
      const sum = (l: Array<{ amount: bigint }>) => l.reduce((a, x) => a + x.amount, 0n);
      const assets = pick('ASSET', 1n), liabilities = pick('LIABILITY', -1n), equity = pick('EQUITY', -1n);
      // Profit that no year-end journal has moved into equity yet.
      const open = -rows.filter(r => r.type === 'REVENUE' || r.type === 'EXPENSE').reduce((a, r) => a + r.net, 0n);
      const show = (l: Array<{ code: string; name: string; amount: bigint }>) => l.map(x => ({ code: x.code, name: x.name, amount: fromMicro(x.amount) }));
      const totalAssets = sum(assets), totalClaims = sum(liabilities) + sum(equity) + open;
      return { asOf, assets: show(assets), totalAssets: fromMicro(totalAssets), liabilities: show(liabilities), totalLiabilities: fromMicro(sum(liabilities)), equity: show(equity), earningsNotYetClosed: fromMicro(open), totalEquity: fromMicro(sum(equity) + open), balanced: totalAssets === totalClaims };
    });
  }
}
