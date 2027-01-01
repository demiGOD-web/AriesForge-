import { useEffect, useMemo, useState } from 'react';
import { ApiError } from '../api/client';
import { productionApi } from '../api/endpoints';
import { formatNumber } from '../components/StatusBadge';
import type { ConsumptionReport } from '../types/api';
import { downloadCsv } from '../utils/csv';

type Mode = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';
const MODES: Mode[] = ['daily', 'weekly', 'monthly', 'yearly', 'custom'];
const title = (s: string) => s[0].toUpperCase() + s.slice(1);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s: string) => new Date(`${s}T00:00:00`);
const shift = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** [start, end) of the chosen period, and where the period before it starts. Weeks start on Monday. */
function range(mode: Mode, date: string, fromText: string, toText: string) {
  if (mode === 'custom') {
    const from = parse(fromText);
    const to = shift(parse(toText), 1);
    return { from, to, previousFrom: shift(from, -Math.round((to.getTime() - from.getTime()) / 86_400_000)) };
  }
  const d = parse(date);
  const y = d.getFullYear();
  const m = d.getMonth();
  if (mode === 'monthly') return { from: new Date(y, m, 1), to: new Date(y, m + 1, 1), previousFrom: new Date(y, m - 1, 1) };
  if (mode === 'yearly') return { from: new Date(y, 0, 1), to: new Date(y + 1, 0, 1), previousFrom: new Date(y - 1, 0, 1) };
  const from = mode === 'weekly' ? shift(d, -((d.getDay() + 6) % 7)) : d;
  const length = mode === 'weekly' ? 7 : 1;
  return { from, to: shift(from, length), previousFrom: shift(from, -length) };
}

function step(mode: Mode, date: string, by: number): string {
  const d = parse(date);
  if (mode === 'monthly') return iso(new Date(d.getFullYear(), d.getMonth() + by, 1));
  if (mode === 'yearly') return iso(new Date(d.getFullYear() + by, 0, 1));
  return iso(shift(d, by * (mode === 'weekly' ? 7 : 1)));
}

type Line = { key: string; name: string; unit: string; place: string; used: number; planned: number; cost: number; plannedCost: number; previousCost: number; runs: number; days: number };

function group(rows: ConsumptionReport['rows'], byPlace: boolean): Line[] {
  const out = new Map<string, Line & { runSet: Set<string>; daySet: Set<number> }>();
  for (const r of rows) {
    const key = byPlace ? `${r.warehouseId}:${r.materialId}` : r.materialId;
    const l = out.get(key) ?? { key, name: r.name, unit: r.unit, place: '', used: 0, planned: 0, cost: 0, plannedCost: 0, previousCost: 0, runs: 0, days: 0, runSet: new Set<string>(), daySet: new Set<number>() };
    l.place = l.place || r.warehouseName;
    l.used += Number(r.usedQty); l.planned += Number(r.plannedQty); l.cost += Number(r.cost); l.plannedCost += Number(r.plannedCost); l.previousCost += Number(r.previousCost);
    r.runIds.forEach((x) => l.runSet.add(x));
    r.days.forEach((x) => l.daySet.add(x));
    l.runs = l.runSet.size; l.days = l.daySet.size;
    out.set(key, l);
  }
  return [...out.values()].sort((a, b) => b.cost - a.cost);
}

const delta = (now: number, before: number) => (before ? `${now >= before ? '▲' : '▼'} ${formatNumber((Math.abs(now - before) / before) * 100)}%` : now ? 'new' : '—');

export function ConsumptionPage() {
  const [mode, setMode] = useState<Mode>('daily');
  const [date, setDate] = useState(() => iso(new Date()));
  const [fromText, setFromText] = useState(() => iso(shift(new Date(), -29)));
  const [toText, setToText] = useState(() => iso(new Date()));
  const [material, setMaterial] = useState('');
  const [place, setPlace] = useState('');
  const [byPlace, setByPlace] = useState(false);
  const [report, setReport] = useState<ConsumptionReport>({ runCount: 0, rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const valid = mode === 'custom' ? !!fromText && !!toText && fromText <= toText : !!date;
  const { from, to, previousFrom } = range(mode, date || iso(new Date()), fromText || iso(new Date()), toText || iso(new Date()));
  const fromKey = from.toISOString();
  const toKey = to.toISOString();
  const previousKey = previousFrom.toISOString();

  useEffect(() => {
    if (!valid) return;
    let stale = false;
    setLoading(true);
    setError('');
    productionApi.consumption({ from: fromKey, to: toKey, previousFrom: previousKey })
      .then((r) => { if (!stale) setReport(r); })
      .catch((err) => { if (!stale) { setReport({ runCount: 0, rows: [] }); setError(err instanceof ApiError ? err.message : 'Could not load materials consumption.'); } })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [fromKey, toKey, previousKey, valid]);

  const materials = useMemo(() => [...new Map(report.rows.map((r) => [r.materialId, r.name]))].sort((a, b) => a[1].localeCompare(b[1])), [report]);
  const places = useMemo(() => [...new Map(report.rows.filter((r) => r.warehouseName).map((r) => [r.warehouseId, r.warehouseName]))], [report]);
  const rows = report.rows.filter((r) => (!material || r.materialId === material) && (!place || r.warehouseId === place));
  const lines = group(rows, byPlace);
  const sum = (f: (l: Line) => number) => lines.reduce((t, l) => t + f(l), 0);
  const cost = sum((l) => l.cost);
  const previousCost = sum((l) => l.previousCost);
  const plannedCost = sum((l) => l.plannedCost);
  const elapsed = Math.max(1, Math.round((Math.min(to.getTime(), shift(new Date(), 1).setHours(0, 0, 0, 0)) - from.getTime()) / 86_400_000));
  const top = lines.find((l) => l.used > 0);
  const label = mode === 'daily' ? iso(from) : `${iso(from)} to ${iso(shift(to, -1))}`;

  const exportCsv = () => downloadCsv(`materials-consumption-${iso(from)}.csv`, [
    [...(byPlace ? ['Location'] : []), 'Material', 'Used', 'Unit', 'Average per day', 'Days used', 'Runs', 'Cost', 'Previous cost', 'Recipe quantity', 'Recipe cost'],
    ...lines.map((l) => [...(byPlace ? [l.place] : []), l.name, l.used, l.unit, l.used / elapsed, l.days, l.runs, l.cost, l.previousCost, l.planned, l.plannedCost]),
  ]);

  return (
    <div>
      <div className="page-header">
        <div><h1 className="page-title">Materials consumption</h1><p className="page-subtitle">Stock used in production, costed at each material’s cost when the run was posted.</p></div>
        <div className="toolbar"><button type="button" className="btn" disabled={!lines.length || loading} onClick={exportCsv}>Export to Excel (CSV)</button></div>
      </div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <div className="toolbar mb-12" role="group" aria-label="Report type">
        {MODES.map((m) => <button key={m} type="button" className={`btn btn-sm ${mode === m ? 'btn-primary' : ''}`} aria-pressed={mode === m} onClick={() => setMode(m)}>{title(m)}</button>)}
      </div>
      <div className="toolbar toolbar-inline mb-12">
        {mode === 'custom' ? (
          <>
            <input className="input" type="date" aria-label="From" value={fromText} onChange={(e) => setFromText(e.target.value)} />
            <input className="input" type="date" aria-label="To" value={toText} onChange={(e) => setToText(e.target.value)} />
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => setDate(step(mode, date || iso(new Date()), -1))}>‹ Previous</button>
            <input className="input" type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
            <button type="button" className="btn" onClick={() => setDate(step(mode, date || iso(new Date()), 1))}>Next ›</button>
            <button type="button" className="btn" onClick={() => setDate(iso(new Date()))}>Today</button>
          </>
        )}
      </div>
      <div className="toolbar toolbar-inline mb-16">
        <select className="select" aria-label="Material" value={material} onChange={(e) => setMaterial(e.target.value)}><option value="">All materials</option>{materials.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        <select className="select" aria-label="Location" value={place} onChange={(e) => setPlace(e.target.value)}><option value="">All locations</option>{places.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        <button type="button" className={`btn btn-sm ${byPlace ? '' : 'btn-primary'}`} aria-pressed={!byPlace} onClick={() => setByPlace(false)}>Summary</button>
        <button type="button" className={`btn btn-sm ${byPlace ? 'btn-primary' : ''}`} aria-pressed={byPlace} onClick={() => setByPlace(true)}>By location</button>
      </div>

      <div className="kpi-row">
        <div className="kpi"><span>Consumption cost</span><strong>{formatNumber(cost)}</strong><small>{delta(cost, previousCost)} vs previous period</small></div>
        <div className="kpi"><span>Materials used</span><strong>{new Set(rows.filter((r) => Number(r.usedQty) > 0).map((r) => r.materialId)).size}</strong><small>{label}</small></div>
        <div className="kpi"><span>Production runs</span><strong>{new Set(rows.flatMap((r) => r.runIds)).size}</strong><small>that used materials</small></div>
        <div className="kpi"><span>Biggest cost</span><strong>{top?.name ?? '—'}</strong><small>{top && cost ? `${formatNumber((top.cost / cost) * 100)}% of cost` : ''}</small></div>
      </div>

      <div className="card mb-16"><div className="table-wrap">
        {loading ? <p className="muted card-body">Loading…</p> : lines.length ? (
          <table className="data-table"><thead><tr>{byPlace ? <th>Location</th> : null}<th>Material</th><th>Used</th><th>Avg / day</th><th>Days used</th><th>Runs</th><th>Cost</th><th>Share</th><th>Vs previous</th></tr></thead><tbody>
            {lines.map((l) => <tr key={l.key}>{byPlace ? <td>{l.place || '—'}</td> : null}<td>{l.name}</td><td>{formatNumber(l.used)} {l.unit}</td><td>{formatNumber(l.used / elapsed)}</td><td>{l.days}</td><td>{l.runs}</td><td>{formatNumber(l.cost)}</td><td>{cost ? `${formatNumber((l.cost / cost) * 100)}%` : '—'}</td><td>{delta(l.cost, l.previousCost)}</td></tr>)}
          </tbody></table>
        ) : <p className="muted card-body">Nothing was used in this period.</p>}
      </div></div>

      {!loading && lines.length ? (
        <div className="card">
          <div className="card-header"><h2 className="card-title">Planned vs actual materials</h2></div>
          <p className="muted card-body">Recipe cost {formatNumber(plannedCost)} · Actual {formatNumber(cost)} · Difference {cost - plannedCost > 0 ? '+' : ''}{formatNumber(cost - plannedCost)}</p>
          <div className="table-wrap"><table className="data-table"><thead><tr>{byPlace ? <th>Location</th> : null}<th>Material</th><th>Recipe says</th><th>Actually used</th><th>Qty difference</th><th>Cost difference</th></tr></thead><tbody>
            {lines.map((l) => <tr key={l.key}>{byPlace ? <td>{l.place || '—'}</td> : null}<td>{l.name}</td><td>{formatNumber(l.planned)} {l.unit}</td><td>{formatNumber(l.used)} {l.unit}</td><td>{formatNumber(l.used - l.planned)}</td><td>{formatNumber(l.cost - l.plannedCost)}</td></tr>)}
          </tbody></table></div>
        </div>
      ) : null}
    </div>
  );
}
