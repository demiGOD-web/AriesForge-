import { micro } from '../sync/sync-count.parse';

type Tx = any;

/**
 * What a customer owes on account, in whole millionths of the company's base currency:
 * everything sold on account, less what was credited back by returns, less the payments that have not been voided.
 * The database works out the same number (function customer_account_balance) when it checks a sale, so the two cannot drift apart.
 */
export async function customerBalance(tx: Tx, tenantId: string, customerId: string): Promise<bigint> {
  const rows: Array<{ balance: string }> = await tx.$queryRaw`SELECT customer_account_balance(${tenantId}, ${customerId})::text AS balance`;
  return micro(rows[0]?.balance ?? '0');
}

/** How much more can be sold on account, or null when the customer has no credit account. */
export async function availableCredit(tx: Tx, tenantId: string, customerId: string): Promise<bigint | null> {
  const c = await tx.customer.findFirst({ where: { tenantId, id: customerId }, select: { creditLimit: true } });
  if (!c || c.creditLimit === null || c.creditLimit === undefined) return null;
  return micro(c.creditLimit) - (await customerBalance(tx, tenantId, customerId));
}
