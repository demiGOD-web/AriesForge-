import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountRole, AccountType } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';

/** What kind of account each role needs. The database enforces the same rule. */
export const ROLE_TYPE: Record<string, AccountType> = {
  CASH: 'ASSET', CARD_CLEARING: 'ASSET', TRANSFER_CLEARING: 'ASSET', MOBILE_CLEARING: 'ASSET', OTHER_CLEARING: 'ASSET', CASH_IN_TRANSIT: 'ASSET', INVENTORY: 'ASSET',
  GOODS_RECEIVED_NOT_INVOICED: 'LIABILITY', SALES_TAX_PAYABLE: 'LIABILITY', SALES_REVENUE: 'REVENUE',
  COST_OF_GOODS_SOLD: 'EXPENSE', CASH_OVER_SHORT: 'EXPENSE', TILL_EXPENSE: 'EXPENSE', RETAINED_EARNINGS: 'EQUITY',
  BANK: 'ASSET', ACCOUNTS_RECEIVABLE: 'ASSET', PURCHASE_TAX_RECEIVABLE: 'ASSET', ACCOUNTS_PAYABLE: 'LIABILITY', SALARIES_PAYABLE: 'LIABILITY', PAYROLL_LIABILITIES: 'LIABILITY',
  STOCK_ADJUSTMENT_EXPENSE: 'EXPENSE', PRODUCTION_OVERHEAD_ABSORBED: 'EXPENSE', PAYROLL_EXPENSE: 'EXPENSE', FX_GAIN_LOSS: 'EXPENSE',
  FUEL_EXPENSE: 'EXPENSE', OWNER_FUNDS: 'EQUITY',
} as Record<string, AccountType>;

/** A plain starting chart. Companies keep their own numbering: only missing codes are added. */
export const STANDARD_CHART: Array<{ code: string; name: string; type: AccountType; role: AccountRole }> = [
  { code: '1000', name: 'Cash', type: 'ASSET', role: 'CASH' },
  { code: '1010', name: 'Cash in transit', type: 'ASSET', role: 'CASH_IN_TRANSIT' },
  { code: '1050', name: 'Bank', type: 'ASSET', role: 'BANK' },
  { code: '1100', name: 'Card payments to collect', type: 'ASSET', role: 'CARD_CLEARING' },
  { code: '1110', name: 'Bank transfers to collect', type: 'ASSET', role: 'TRANSFER_CLEARING' },
  { code: '1120', name: 'Mobile payments to collect', type: 'ASSET', role: 'MOBILE_CLEARING' },
  { code: '1190', name: 'Other payments to collect', type: 'ASSET', role: 'OTHER_CLEARING' },
  { code: '1200', name: 'Inventory', type: 'ASSET', role: 'INVENTORY' },
  { code: '1300', name: 'Accounts receivable', type: 'ASSET', role: 'ACCOUNTS_RECEIVABLE' },
  { code: '1400', name: 'Purchase tax to recover', type: 'ASSET', role: 'PURCHASE_TAX_RECEIVABLE' },
  { code: '2000', name: 'Accounts payable', type: 'LIABILITY', role: 'ACCOUNTS_PAYABLE' },
  { code: '2100', name: 'Goods received, not invoiced', type: 'LIABILITY', role: 'GOODS_RECEIVED_NOT_INVOICED' },
  { code: '2200', name: 'Sales tax payable', type: 'LIABILITY', role: 'SALES_TAX_PAYABLE' },
  { code: '2300', name: 'Salaries payable', type: 'LIABILITY', role: 'SALARIES_PAYABLE' },
  { code: '2310', name: 'Payroll deductions and contributions payable', type: 'LIABILITY', role: 'PAYROLL_LIABILITIES' },
  { code: '3000', name: "Owner's funds", type: 'EQUITY', role: 'OWNER_FUNDS' },
  { code: '3100', name: 'Retained earnings', type: 'EQUITY', role: 'RETAINED_EARNINGS' },
  { code: '4000', name: 'Sales', type: 'REVENUE', role: 'SALES_REVENUE' },
  { code: '5000', name: 'Cost of goods sold', type: 'EXPENSE', role: 'COST_OF_GOODS_SOLD' },
  { code: '5100', name: 'Stock adjustments and write-offs', type: 'EXPENSE', role: 'STOCK_ADJUSTMENT_EXPENSE' },
  { code: '5200', name: 'Production overhead absorbed', type: 'EXPENSE', role: 'PRODUCTION_OVERHEAD_ABSORBED' },
  { code: '5520', name: 'Fuel and transport', type: 'EXPENSE', role: 'FUEL_EXPENSE' },
  { code: '6000', name: 'Payroll expense', type: 'EXPENSE', role: 'PAYROLL_EXPENSE' },
  { code: '6900', name: 'Cash over and short', type: 'EXPENSE', role: 'CASH_OVER_SHORT' },
  { code: '6910', name: 'Paid out of the till', type: 'EXPENSE', role: 'TILL_EXPENSE' },
  { code: '6950', name: 'Exchange gains and losses', type: 'EXPENSE', role: 'FX_GAIN_LOSS' },
];

export function parseDay(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw new BadRequestException('Dates are written YYYY-MM-DD');
  return d;
}
export const dayText = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class AccountingSetupService {
  constructor(private readonly db: TenantPrismaService) {}

  mappings(tenantId: string) {
    return this.db.run(tenantId, async tx => {
      const rows = await tx.accountMapping.findMany({ where: { tenantId }, include: { account: { select: { id: true, code: true, name: true, type: true } } }, orderBy: { role: 'asc' }, take: 100 });
      const set = new Set(rows.map((r: any) => r.role));
      return { mappings: rows, missing: Object.keys(ROLE_TYPE).filter(r => !set.has(r)) };
    });
  }

  setMapping(tenantId: string, userId: string, role: string, accountId: string) {
    const want = ROLE_TYPE[role];
    if (!want) throw new BadRequestException('Unknown account role');
    return this.db.runAudited(tenantId, userId, async tx => {
      const account = await tx.account.findFirst({ where: { tenantId, id: accountId, isActive: true } });
      if (!account) throw new NotFoundException('Account not found');
      if (account.type !== want) throw new BadRequestException(`${role} needs a ${want.toLowerCase()} account`);
      return tx.accountMapping.upsert({ where: { tenantId_role: { tenantId, role: role as AccountRole } }, create: { tenantId, role: role as AccountRole, accountId, updatedBy: userId }, update: { accountId, updatedBy: userId } });
    }, { action: 'ACCOUNT_MAPPING_SET', entityType: 'AccountMapping', entityId: r => r.id, metadata: r => ({ role: r.role, accountId: r.accountId }) });
  }

  /** Adds the standard accounts that are missing and points every role that has no account yet at one. Safe to run again. */
  seedChart(tenantId: string, userId: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const have = await tx.account.findMany({ where: { tenantId, code: { in: STANDARD_CHART.map(x => x.code) } } });
      const byCode = new Map<string, any>(have.map((a: any) => [a.code, a]));
      const mapped = new Set((await tx.accountMapping.findMany({ where: { tenantId }, select: { role: true } })).map((m: any) => m.role));
      let created = 0, mappedNow = 0; const skipped: string[] = [];
      for (const row of STANDARD_CHART) {
        let account = byCode.get(row.code);
        if (!account) { account = await tx.account.create({ data: { tenantId, code: row.code, name: row.name, type: row.type } }); created++; }
        if (mapped.has(row.role)) continue;
        if (account.type !== row.type || !account.isActive) { skipped.push(`${row.role}: account ${row.code} already exists as something else`); continue; }
        await tx.accountMapping.create({ data: { tenantId, role: row.role, accountId: account.id, updatedBy: userId } });
        mappedNow++;
      }
      return { created, mapped: mappedNow, skipped };
    }, { action: 'ACCOUNTING_CHART_SEEDED', entityType: 'Account', entityId: () => 'chart', metadata: r => ({ created: r.created, mapped: r.mapped, skipped: r.skipped.length }) });
  }

  async lock(tenantId: string) {
    return this.db.run(tenantId, async tx => {
      const s = await tx.accountingSetting.findFirst({ where: { tenantId } });
      return { lockedThrough: s?.lockedThrough ? dayText(s.lockedThrough) : null };
    });
  }

  /** Closing a period is for any accountant. Opening one again is the owner's decision. */
  async setLock(p: TenantPrincipal, lockedThrough: string | undefined, reason: string) {
    const next = lockedThrough ? parseDay(lockedThrough) : null;
    if (next && next.getTime() > Date.now()) throw new BadRequestException('A period that has not ended yet cannot be closed');
    return this.db.runAudited(p.tenantId, p.userId, async tx => {
      const cur = await tx.accountingSetting.findFirst({ where: { tenantId: p.tenantId } });
      const was: Date | null = cur?.lockedThrough ?? null;
      const movesBack = was !== null && (next === null || next.getTime() < was.getTime());
      if (movesBack && p.role !== 'OWNER') throw new ForbiddenException('Only an owner can open a closed period again');
      const row = await tx.accountingSetting.upsert({ where: { tenantId: p.tenantId }, create: { tenantId: p.tenantId, lockedThrough: next, updatedBy: p.userId }, update: { lockedThrough: next, updatedBy: p.userId } });
      return { id: row.id, lockedThrough: row.lockedThrough ? dayText(row.lockedThrough) : null, was: was ? dayText(was) : null, reason };
    }, { action: 'ACCOUNTING_LOCK_SET', entityType: 'AccountingSetting', entityId: r => r.id, metadata: r => ({ lockedThrough: r.lockedThrough, was: r.was, reason: r.reason }) });
  }
}
