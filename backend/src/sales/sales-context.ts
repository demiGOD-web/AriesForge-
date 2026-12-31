import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { MoneyError } from './sales-math';

export type Tx = Prisma.TransactionClient;

/** These roles can use any till, change a price, give a discount, and take returns. A STAFF member can only sell at the places they are assigned to. */
export const WIDE_ROLES: string[] = ['OWNER', 'ADMIN', 'MANAGER'];
export const isWide = (p: TenantPrincipal) => WIDE_ROLES.includes(p.role);

/** Runs money maths and turns a broken till rule into a 400 with its message. */
export function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof MoneyError) throw new BadRequestException(e.message);
    throw e;
  }
}

/** The person who opened a session works in it; managers and above can step in. */
export function mustUseSession(session: { openedBy: string }, p: TenantPrincipal) {
  if (!isWide(p) && session.openedBy !== p.userId) throw new ForbiddenException('This till session was opened by someone else');
}

/** Places a STAFF member is assigned to, or null when the role is not limited by place. */
export async function assignedPlaces(tx: Tx, p: TenantPrincipal): Promise<string[] | null> {
  if (isWide(p) || p.role !== 'STAFF') return null;
  const rows = await tx.membershipLocation.findMany({ where: { tenantId: p.tenantId, membership: { userId: p.userId } }, select: { warehouseId: true } });
  return rows.map((r) => r.warehouseId);
}

/**
 * Where a till sells from and in what money: the location, its branch, the branch's operating currency (the sale currency),
 * how many decimals that currency has, and the rate to the company's base currency.
 */
export async function loadPlace(tx: Tx, tenantId: string, warehouseId: string, at: Date) {
  const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id: warehouseId }, include: { branch: true } });
  if (!warehouse) throw new NotFoundException('Location not found');
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
  if (!tenant) throw new NotFoundException('Company not found');
  const currencyCode = warehouse.branch.operatingCurrencyCode;
  const currency = await tx.currency.findUnique({ where: { code: currencyCode }, select: { decimalPlaces: true } });
  const dp = currency?.decimalPlaces ?? 2;
  let fx = new Prisma.Decimal(1);
  if (currencyCode !== tenant.baseCurrencyCode) {
    const direct = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: currencyCode, toCurrencyCode: tenant.baseCurrencyCode, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
    if (direct) fx = direct.rate;
    else {
      const inverse = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: tenant.baseCurrencyCode, toCurrencyCode: currencyCode, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
      if (!inverse) throw new BadRequestException(`No effective exchange rate found for ${currencyCode}/${tenant.baseCurrencyCode}`);
      fx = new Prisma.Decimal(1).div(inverse.rate);
    }
  }
  return { warehouse, branch: warehouse.branch, currencyCode, baseCurrencyCode: tenant.baseCurrencyCode, dp, fx };
}
