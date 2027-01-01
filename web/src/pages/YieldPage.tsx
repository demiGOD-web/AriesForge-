import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { inventoryApi, productionApi } from '../api/endpoints';
import { formatNumber } from '../components/StatusBadge';
import type { Warehouse, YieldReport } from '../types/api';

const PERIODS = [{ days: 7, label: '7 days' }, { days: 30, label: '30 days' }, { days: 90, label: '90 days' }, { days: 365, label: '1 year' }];

export function YieldPage() {
  const [days, setDays] = useState(30);
  const [warehouseId, setWarehouseId] = useState('');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [rows, setRows] = useState<YieldReport['rows']>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    inventoryApi.listWarehouses(false).then(setWarehouses).catch(() => setWarehouses([]));
  }, []);

  useEffect(() => {
    let stale = false;
    const to = new Date();
    to.setHours(24, 0, 0, 0);
    const from = new Date(to);
    from.setDate(from.getDate() - days);
    setLoading(true);
    setError('');
    productionApi.yieldReport({ from: from.toISOString(), to: to.toISOString(), warehouseId: warehouseId || undefined })
      .then((r) => { if (!stale) setRows(r.rows); })
      .catch((err) => { if (!stale) { setRows([]); setError(err instanceof ApiError ? err.message : 'Could not load the yield report.'); } })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [days, warehouseId]);

  const table = rows.map((r) => {
    const planned = Number(r.plannedQty);
    const variance = planned ? Number(r.goodOfPlannedQty) - planned : null;
    return { ...r, planned, variance, yieldPct: planned ? (Number(r.goodOfPlannedQty) / planned) * 100 : null };
  }).sort((a, b) => Math.abs(b.variance ?? 0) - Math.abs(a.variance ?? 0));
  const total = (f: (r: (typeof table)[number]) => number) => table.reduce((t, r) => t + f(r), 0);
  const planned = total((r) => r.planned);
  const goodPlanned = total((r) => Number(r.goodOfPlannedQty));
  const unplanned = total((r) => r.unplannedRuns);

  return (
    <div>
      <div className="page-header"><div><h1 className="page-title">Production yield & variance</h1><p className="page-subtitle">Good output against plan. A report only: it changes no stock or accounts.</p></div></div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <div className="toolbar toolbar-inline mb-16">
        {PERIODS.map((p) => <button key={p.days} type="button" className={`btn btn-sm ${days === p.days ? 'btn-primary' : ''}`} aria-pressed={days === p.days} onClick={() => setDays(p.days)}>{p.label}</button>)}
        <select className="select" aria-label="Location" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}><option value="">All locations</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
      </div>
      <div className="kpi-row">
        <div className="kpi"><span>Good yield</span><strong>{planned ? `${((goodPlanned / planned) * 100).toFixed(1)}%` : '—'}</strong><small>{planned ? `${formatNumber(goodPlanned)} of ${formatNumber(planned)} planned` : 'No planned quantities'}</small></div>
        <div className="kpi"><span>Good output</span><strong>{formatNumber(total((r) => Number(r.goodQty)))}</strong><small>All runs</small></div>
        <div className="kpi warn"><span>Rejected</span><strong>{formatNumber(total((r) => Number(r.rejectedQty)))}</strong><small>Units spoilt in runs</small></div>
      </div>
      {unplanned ? <div className="alert alert-info">{unplanned} run{unplanned === 1 ? ' has' : 's have'} no planned quantity, so {unplanned === 1 ? 'it is' : 'they are'} left out of yield and variance.</div> : null}
      <div className="card"><div className="table-wrap">
        {loading ? <p className="muted card-body">Loading…</p> : table.length ? (
          <table className="data-table"><thead><tr><th>Product</th><th>Runs</th><th>Planned</th><th>Good (planned runs)</th><th>Good (all runs)</th><th>Variance</th><th>Yield</th><th>Rejected</th></tr></thead><tbody>
            {table.map((r) => <tr key={r.key}><td>{r.name}</td><td>{r.runs}</td><td>{r.planned ? formatNumber(r.planned) : '—'}</td><td>{r.planned ? formatNumber(r.goodOfPlannedQty) : '—'}</td><td>{formatNumber(r.goodQty)}</td><td>{r.variance === null ? '—' : <span className={r.variance < 0 ? 'badge badge-danger' : r.variance > 0 ? 'badge badge-warn' : 'badge badge-ok'}>{r.variance > 0 ? '+' : ''}{formatNumber(r.variance)}</span>}</td><td>{r.yieldPct === null ? '—' : `${r.yieldPct.toFixed(1)}%`}</td><td>{formatNumber(r.rejectedQty)}</td></tr>)}
          </tbody></table>
        ) : <p className="muted card-body">No production runs in this period.</p>}
      </div></div>
    </div>
  );
}
