/**
 * Compares what a supplier has billed on an order with what has arrived, as the old app did before approving.
 * Both sides are before tax. Bills have no lines here, so the check is for the whole order, not item by item.
 */
export function billCheck(
  bills: Array<{ purchaseOrderId?: string | null; currencyCode: string; subtotal: number | string; status: string }>,
  order: { id: string; currencyCode: string },
  receivedValue: number | string,
): string | null {
  const billed = bills
    .filter((b) => b.purchaseOrderId === order.id && b.currencyCode === order.currencyCode && b.status !== 'VOID')
    .reduce((sum, b) => sum + Number(b.subtotal), 0);
  const over = billed - Number(receivedValue);
  return over > 0.005 ? `Billed ${order.currencyCode} ${over.toFixed(2)} more (before tax) than has been received on this order.` : null;
}
