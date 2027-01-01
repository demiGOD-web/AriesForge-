import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api/client';
import { productsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { useAuth } from '../context/AuthContext';
import type { Product } from '../types/api';

type Rejection = { id: string; no: string; quantity: string; reason: string; note?: string | null; status: string; value: string | null; raisedBy: string; raisedAt: string; decidedAt?: string | null; decisionNote?: string | null; variantId?: string | null; product: { name: string }; warehouse: { name: string } };
const REASONS: Record<string, string> = { Burnt: '#b83a2e', Underweight: '#2f6bbd', Misshapen: '#8257c9', Contaminated: '#c61f5b', Expired: '#8aa0ad', 'Damaged pack': '#d18a12', Other: '#8c9992' };
const STATUS: Record<string, string> = { PENDING: 'Pending review', APPROVED: 'Approved', DECLINED: 'Declined' };
const num = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const when = (v: string) => new Date(v).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function RejectionsPage() {
  const { user } = useAuth();
  const money = (v: number) => `${user?.baseCurrencyCode || ''} ${num(v)}`;
  const reviewer = ['OWNER', 'ADMIN', 'MANAGER'].includes(user?.role || '');
  const [rows, setRows] = useState<Rejection[]>([]);
  const [places, setPlaces] = useState<Array<{ id: string; name: string }>>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [days, setDays] = useState('7');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [openId, setOpenId] = useState('');
  const [draft, setDraft] = useState<{ warehouseId: string; productId: string; variantId: string; quantity: string; reason: string; note: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setRows(await apiRequest<Rejection[]>('/rejections')); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not load rejections.'); }
  }, []);
  useEffect(() => {
    void load();
    if (user?.role === 'ACCOUNTANT') return;
    Promise.all([apiRequest<Array<{ id: string; name: string }>>('/rejections/places'), productsApi.list(false)])
      .then(([w, p]) => { setPlaces(w); setProducts(p); })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load items and locations.'));
  }, [load, user?.role]);

  async function run(action: () => Promise<unknown>, done: () => void) {
    setBusy(true); setError('');
    try { await action(); done(); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'That did not work.'); }
    finally { setBusy(false); }
  }
  function raise(e: FormEvent) {
    e.preventDefault(); if (!draft) return;
    void run(() => apiRequest('/rejections', { method: 'POST', body: { ...draft, variantId: draft.variantId || undefined, note: draft.note.trim() || undefined } }), () => setDraft(null));
  }
  function decide(r: Rejection, approve: boolean) {
    const note = approve ? undefined : window.prompt('Why is this declined?')?.trim();
    if (approve ? !window.confirm(`Approve ${r.no} and write ${Number(r.quantity)} ${r.product.name} off stock?`) : !note) return;
    void run(() => apiRequest(`/rejections/${r.id}/decide`, { method: 'POST', body: { approve, note } }), () => undefined);
  }

  const since = Date.now() - Number(days) * 86_400_000;
  const inPeriod = rows.filter((r) => new Date(r.raisedAt).getTime() >= since);
  const lost = inPeriod.filter((r) => r.status === 'APPROVED');
  const total = (list: Rejection[]) => list.reduce((s, r) => s + Number(r.value || 0), 0);
  const byReason = Object.keys(REASONS).map((k) => ({ k, value: total(lost.filter((r) => r.reason === k)) })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const shown = inPeriod.filter((r) => (!status || r.status === status) && (!reason || r.reason === reason) && `${r.no} ${r.product.name} ${r.warehouse.name}`.toLowerCase().includes(search.trim().toLowerCase()));
  const open = rows.find((r) => r.id === openId);
  const sizes = products.find((p) => p.id === draft?.productId)?.variants?.filter((v) => v.isActive !== false) || [];
  const chip = (r: string) => <span className="reason-chip"><i style={{ background: REASONS[r] }} />{r}</span>;

  return <div>
    <div className="page-header"><div><h1 className="page-title">Rejections</h1><p className="page-subtitle">Every rejected item is a document. Stock is written off when it is approved.</p></div>{user?.role !== 'ACCOUNTANT' ? <button className="btn btn-primary" onClick={() => setDraft({ warehouseId: places[0]?.id || '', productId: '', variantId: '', quantity: '', reason: 'Burnt', note: '' })}>Record waste</button> : null}</div>
    {error && !draft ? <div className="alert alert-danger">{error}</div> : null}
    <div className="kpi-row">
      <div className="kpi"><span>Lost, {days} days</span><strong>{money(total(lost))}</strong><small>Approved, at standard cost</small></div>
      <div className="kpi"><span>Units rejected</span><strong>{num(inPeriod.filter((r) => r.status !== 'DECLINED').reduce((s, r) => s + Number(r.quantity), 0))}</strong><small>{inPeriod.length} documents</small></div>
      <div className="kpi warn"><span>Awaiting review</span><strong>{rows.filter((r) => r.status === 'PENDING').length}</strong><small>All dates</small></div>
    </div>
    {byReason.length ? <div className="card mb-16"><div className="card-header">Why items were rejected, {days} days</div>{byReason.map((x) => <div className="reason-bar" key={x.k}><div><span>{chip(x.k)}</span><strong>{money(x.value)}</strong></div><div className="track"><i style={{ width: `${(x.value / byReason[0].value) * 100}%`, background: REASONS[x.k] }} /></div></div>)}</div> : null}
    <div className="toolbar mb-16">
      <input className="input search-input" placeholder="Document, product, location" value={search} onChange={(e) => setSearch(e.target.value)} />
      <select className="select" value={days} onChange={(e) => setDays(e.target.value)}>{['1', '7', '30', '90'].map((d) => <option key={d} value={d}>Last {d} {d === '1' ? 'day' : 'days'}</option>)}</select>
      <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select className="select" value={reason} onChange={(e) => setReason(e.target.value)}><option value="">All reasons</option>{Object.keys(REASONS).map((k) => <option key={k}>{k}</option>)}</select>
    </div>
    <div className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Document</th><th>Date and time</th><th>Product</th><th>Reason</th><th>Location</th><th>Qty</th><th>Value</th><th>Status</th></tr></thead><tbody>{shown.map((r) => <tr key={r.id}><td><button className="link-btn" onClick={() => setOpenId(r.id)}>{r.no}</button></td><td>{when(r.raisedAt)}</td><td>{r.product.name}</td><td>{chip(r.reason)}</td><td>{r.warehouse.name}</td><td>{Number(r.quantity)}</td><td>{r.value === null ? 'No cost set' : money(Number(r.value))}</td><td>{STATUS[r.status]}</td></tr>)}</tbody></table></div></div>
    {open ? <aside className="drawer" aria-label={`Rejection ${open.no}`}>
      <header><div><strong>Rejection {open.no}</strong><small>{open.product.name} · {Number(open.quantity)} · {open.warehouse.name}</small></div><button className="btn btn-sm" onClick={() => setOpenId('')} aria-label="Close">×</button></header>
      <ol className="timeline">
        <li><span>Raised</span><strong>{when(open.raisedAt)}</strong><small>{open.raisedBy === user?.id ? 'By you' : ''} {open.warehouse.name}</small></li>
        <li><span>What was rejected</span><strong>{Number(open.quantity)} of {open.product.name}</strong><small>{open.reason}{open.note ? ` — ${open.note}` : ''}</small></li>
        <li className={open.status === 'PENDING' ? 'now' : ''}><span>Review</span><strong>{STATUS[open.status]}</strong><small>{open.decidedAt ? `${when(open.decidedAt)} ${open.decisionNote || ''}` : 'Waiting for a reviewer'}</small></li>
        <li><span>Money</span><strong>{open.status !== 'APPROVED' ? 'Nothing written off' : open.value === null ? 'Stock written off; no cost set' : `${money(Number(open.value))} written off`}</strong><small>At standard cost</small></li>
      </ol>
      {open.status === 'PENDING' && reviewer ? <footer><button className="btn btn-primary" disabled={busy} onClick={() => decide(open, true)}>Approve</button><button className="btn" disabled={busy} onClick={() => decide(open, false)}>Decline</button></footer> : null}
    </aside> : null}
    {draft ? <Modal title="Record waste" onClose={() => setDraft(null)}><form className="auth-form" onSubmit={raise}>
      <div className="field"><label>Location</label><select className="select" required value={draft.warehouseId} onChange={(e) => setDraft({ ...draft, warehouseId: e.target.value })}><option value="">Choose a location</option>{places.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
      <div className="field"><label>Item</label><select className="select" required value={draft.productId} onChange={(e) => setDraft({ ...draft, productId: e.target.value, variantId: '' })}><option value="">Choose an item</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      {sizes.length ? <div className="field"><label>Size</label><select className="select" required value={draft.variantId} onChange={(e) => setDraft({ ...draft, variantId: e.target.value })}><option value="">Choose a size</option>{sizes.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div> : null}
      <div className="field"><label>Quantity</label><input className="input" type="number" step="any" min="0.000001" required value={draft.quantity} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} /></div>
      <div className="field"><label>Reason</label><select className="select" value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })}>{Object.keys(REASONS).map((k) => <option key={k}>{k}</option>)}</select></div>
      <div className="field"><label>Note (optional)</label><input className="input" maxLength={300} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <button className="btn btn-primary" disabled={busy}>Send for review</button>
    </form></Modal> : null}
  </div>;
}
