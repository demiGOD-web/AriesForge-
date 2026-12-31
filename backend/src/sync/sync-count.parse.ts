/** What a device sends for a stock count. Untrusted: every field is checked here before it is used. */
export interface CountRequest {
  itemCode: string;
  locationCode: string;
  countedQty: number;
  reference: string;
  countedBy: string;
}

const CODE = /^[A-Za-z0-9._\-\/ ]{1,64}$/;
export const MAX_COUNT_QTY = 1_000_000_000;

export function parseCountPayload(raw: unknown): { ok: true; value: CountRequest } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'The count has no details.' };
  const o = raw as Record<string, unknown>;
  const itemCode = typeof o.itemCode === 'string' ? o.itemCode.trim() : '';
  const locationCode = typeof o.locationCode === 'string' ? o.locationCode.trim() : '';
  if (!CODE.test(itemCode)) return { ok: false, reason: 'The item code is missing or not valid.' };
  if (!CODE.test(locationCode)) return { ok: false, reason: 'The location code is missing or not valid.' };
  const q = o.countedQty;
  if (typeof q !== 'number' || !Number.isFinite(q) || q < 0 || q > MAX_COUNT_QTY) return { ok: false, reason: 'The counted quantity is not valid.' };
  const reference = typeof o.reference === 'string' ? o.reference.trim().slice(0, 40) : '';
  const countedBy = typeof o.countedBy === 'string' ? o.countedBy.trim().slice(0, 60) : '';
  return { ok: true, value: { itemCode, locationCode, countedQty: Number(q.toFixed(6)), reference, countedBy } };
}

/** Decimal(20,6) value as whole millionths, so sums are exact. Accepts a number, a string or a Prisma Decimal. */
export function micro(v: unknown): bigint {
  const s = typeof v === 'number' ? v.toFixed(6) : typeof v === 'string' ? v : (v as { toFixed(n: number): string }).toFixed(6);
  const m = /^(-?)(\d+)(?:\.(\d{0,6})\d*)?$/.exec(s.trim());
  if (!m) throw new Error('Not a decimal number');
  const n = BigInt(m[2]) * 1_000_000n + BigInt((m[3] ?? '').padEnd(6, '0'));
  return m[1] === '-' ? -n : n;
}

export function fromMicro(n: bigint): string {
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, '0')}`;
}
