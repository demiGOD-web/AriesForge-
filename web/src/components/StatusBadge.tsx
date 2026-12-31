export function StatusBadge({ status }: { status: string }) {
  const s = status.toUpperCase();
  let cls = 'badge badge-neutral';
  if (s === 'ACTIVE' || s === 'APPROVED' || s === 'RECEIVED' || s === 'OK' || s === 'BALANCED') cls = 'badge badge-ok';
  else if (s === 'DRAFT' || s === 'PARTIALLY_RECEIVED' || s === 'PENDING') cls = 'badge badge-warn';
  else if (s === 'CANCELLED' || s === 'INACTIVE' || s === 'VOID' || s === 'OUT OF BALANCE') cls = 'badge badge-danger';
  else if (s === 'CLOSED' || s === 'MATERIAL' || s === 'PRODUCT') cls = 'badge badge-info';
  return <span className={cls}>{status.replace(/_/g, ' ')}</span>;
}

export function formatNumber(value: number | string | null | undefined): string {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(d);
}
