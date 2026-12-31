import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { ApiError } from '../api/client';
import { stockCountsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber, StatusBadge } from '../components/StatusBadge';
import type { CountSheet, CountSheetOptions, MyStockCount, PendingStockCount, CountSpotCheck } from '../types/api';

type Tab = 'pending' | 'sheets' | 'spot' | 'mine';
const today = () => new Date().toISOString().slice(0, 10);

export function CountReviewPage() {
  const [tab, setTab] = useState<Tab>('pending');
  const [pending, setPending] = useState<PendingStockCount[]>([]);
  const [sheets, setSheets] = useState<CountSheet[]>([]);
  const [spotChecks, setSpotChecks] = useState<CountSpotCheck[]>([]);
  const [mine, setMine] = useState<MyStockCount[]>([]);
  const [options, setOptions] = useState<CountSheetOptions>({ places: [], people: [] });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState({ warehouseId: '', title: '', dueDate: today(), assignedTo: '', productIds: [] as string[] });
  const [noteBySeq, setNoteBySeq] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const results = await Promise.allSettled([
        stockCountsApi.pending(), stockCountsApi.sheets(), stockCountsApi.spotChecks(), stockCountsApi.mine(),
      ]);
      if (results[0].status === 'fulfilled') setPending(results[0].value);
      if (results[1].status === 'fulfilled') setSheets(results[1].value);
      if (results[2].status === 'fulfilled') setSpotChecks(results[2].value);
      if (results[3].status === 'fulfilled') setMine(results[3].value);
      if (results.every((r) => r.status === 'rejected')) throw results[0].status === 'rejected' ? results[0].reason : new Error('Could not load stock counts.');
      if (results[0].status === 'rejected' && results[1].status === 'rejected' && results[2].status === 'rejected') {
        setError('Your current job does not have stock-count review access. You can still view your own submitted counts if available.');
      }
      try { setOptions(await stockCountsApi.sheetOptions()); } catch { /* non-review roles may not create sheets */ }
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load stock count information.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function decide(row: PendingStockCount, action: 'approve' | 'recount' | 'reject') {
    const note = (noteBySeq[row.serverSeq] || '').trim();
    if (action === 'recount' && note.length < 3) { setError('Enter a note of at least 3 characters explaining what must be recounted.'); return; }
    if (action === 'approve' && !window.confirm(`Approve count #${row.serverSeq} and post its stock difference to the ledger?`)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (action === 'approve') { const result = await stockCountsApi.approve(row.serverSeq, note || undefined); setNotice(`Count #${row.serverSeq} approved. Stock change: ${formatNumber(result.change ?? 0)}.`); }
      else if (action === 'recount') { await stockCountsApi.recount(row.serverSeq, note); setNotice(`Count #${row.serverSeq} sent back for recount.`); }
      else { if (!window.confirm(`Reject count #${row.serverSeq}? No stock will be changed.`)) return; await stockCountsApi.reject(row.serverSeq, note || undefined); setNotice(`Count #${row.serverSeq} rejected. Stock was not changed.`); }
      await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not process the count.'); }
    finally { setBusy(false); }
  }

  async function createSheet(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const result = await stockCountsApi.createSheet({ warehouseId: draft.warehouseId, title: draft.title.trim(), dueDate: new Date(`${draft.dueDate}T12:00:00`).toISOString(), assignedTo: draft.assignedTo || undefined, productIds: draft.productIds.length ? draft.productIds : undefined });
      setNotice(`Count sheet created with ${result.lines} items. Counts must still be sent from a synced device and reviewed here.`);
      setSheetOpen(false); setDraft({ warehouseId: '', title: '', dueDate: today(), assignedTo: '', productIds: [] }); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not create count sheet.'); }
    finally { setBusy(false); }
  }

  async function closeSheet(sheet: CountSheet) {
    if (!window.confirm(`Close count sheet “${sheet.title}”?`)) return;
    setBusy(true); setError('');
    try { await stockCountsApi.closeSheet(sheet.id); setNotice(`Count sheet “${sheet.title}” closed.`); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not close count sheet.'); }
    finally { setBusy(false); }
  }

  const ready = pending.filter((x) => x.status === 'READY');
  const small = ready.filter((x) => x.small && x.canApprove !== false);
  return <div>
    <div className="page-header"><div><h1 className="page-title">Stock count review</h1><p className="page-subtitle">Review counts synced from desktop and mobile devices. Approval is the only action that posts a stock adjustment.</p></div><div className="toolbar"><button className="btn" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button><button className="btn btn-primary" onClick={() => { setError(''); setSheetOpen(true); }}><Plus size={15}/> New count sheet</button></div></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}{notice ? <div className="alert alert-ok">{notice}</div> : null}
    <div className="stat-grid"><div className="stat-card"><span>Waiting for review</span><strong>{pending.length}</strong></div><div className="stat-card"><span>Ready to approve</span><strong>{ready.length}</strong></div><div className="stat-card"><span>Small differences</span><strong>{small.length}</strong></div><div className="stat-card"><span>Open count sheets</span><strong>{sheets.filter((x) => x.status === 'OPEN').length}</strong></div></div>
    <div className="toolbar" style={{ margin: '16px 0' }}>
      {(['pending', 'sheets', 'spot', 'mine'] as Tab[]).map((key) => <button key={key} className={`btn ${tab === key ? 'btn-primary' : ''}`} onClick={() => setTab(key)}>{({ pending: 'Pending review', sheets: 'Count sheets', spot: 'Auditor spot checks', mine: 'My submitted counts' })[key]}</button>)}
    </div>
    {tab === 'pending' ? <div className="count-review-list">{pending.length === 0 ? <div className="card empty-state">{loading ? 'Loading counts...' : 'No counts are waiting for review.'}</div> : pending.map((row) => <article className="card count-review-card" key={row.serverSeq}>
      <div className="card-header"><div><h3>{row.product?.name || row.itemCode || `Count #${row.serverSeq}`}</h3><p className="muted">{row.product?.sku || row.itemCode} · {row.warehouse?.name || row.locationCode} · {new Date(row.countedAt).toLocaleString()}</p></div><StatusBadge status={row.status}/></div>
      {row.status === 'READY' ? <><div className="stat-grid"><div className="stat-card"><span>Counted</span><strong>{formatNumber(row.counted)}</strong></div><div className="stat-card"><span>Server at count time</span><strong>{formatNumber(row.serverAtCount)}</strong></div><div className="stat-card"><span>Difference</span><strong>{Number(row.change) > 0 ? '+' : ''}{formatNumber(row.change)}</strong></div><div className="stat-card"><span>Difference value</span><strong>{row.value == null ? 'Unknown' : formatNumber(row.value)}</strong></div></div>{row.stockMovedSinceCount ? <p className="muted">Stock has moved since this count. Only the difference measured at count time will be posted; later movements are preserved.</p> : null}{row.canApprove === false ? <div className="alert alert-info">This variance requires finance approval. You can send it back or reject it.</div> : null}</> : <div className="alert alert-info"><ShieldAlert size={16}/> {row.problem || 'This count needs attention.'}</div>}
      <p className="muted">{row.reference ? `Reference: ${row.reference} · ` : ''}{row.countedBy ? `Counted by ${row.countedBy} · ` : ''}Device: {row.deviceId}</p>
      <div className="field"><label htmlFor={`count-note-${row.serverSeq}`}>Decision note</label><input id={`count-note-${row.serverSeq}`} className="input" maxLength={200} value={noteBySeq[row.serverSeq] || ''} onChange={(e) => setNoteBySeq((old) => ({ ...old, [row.serverSeq]: e.target.value }))} placeholder="Optional note; required for recount"/></div>
      <div className="toolbar">{row.status === 'READY' && row.canApprove !== false ? <button className="btn btn-primary" disabled={busy} onClick={() => void decide(row, 'approve')}>Approve &amp; post</button> : null}<button className="btn" disabled={busy} onClick={() => void decide(row, 'recount')}>Send for recount</button><button className="btn" disabled={busy} onClick={() => void decide(row, 'reject')}>Reject</button></div>
    </article>)}</div> : null}
    {tab === 'sheets' ? <div className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Count sheet</th><th>Location</th><th>Due</th><th>Progress</th><th>Status</th><th>Action</th></tr></thead><tbody>{sheets.map((s) => <tr key={s.id}><td><strong>{s.title}</strong>{s.overdue ? <span className="badge badge-danger">Overdue</span> : null}{s.missing?.length ? <details><summary>{s.missing.length} outstanding items</summary>{s.missing.map((m) => <div key={m.sku}>{m.sku} — {m.name}</div>)}</details> : null}</td><td>{s.warehouse.name}</td><td>{new Date(s.dueDate).toLocaleDateString()}</td><td>{s.counted} / {s.total}</td><td><StatusBadge status={s.status}/></td><td>{s.status === 'OPEN' ? <button className="btn btn-sm" disabled={busy} onClick={() => void closeSheet(s)}>Close sheet</button> : '—'}</td></tr>)}</tbody></table>{!sheets.length ? <div className="empty-state">{loading ? 'Loading count sheets...' : 'No count sheets are available.'}</div> : null}</div></div> : null}
    {tab === 'spot' ? <div className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Item</th><th>Location</th><th>Counted</th><th>Server at count</th><th>Difference</th><th>Latest regular count</th><th>Counted at</th></tr></thead><tbody>{spotChecks.map((r) => <tr key={r.serverSeq}><td>{r.product?.name || r.itemCode} <span className="muted mono">{r.itemCode}</span></td><td>{r.warehouse?.name || r.locationCode}</td><td>{formatNumber(r.counted)}</td><td>{formatNumber(r.serverAtCount)}</td><td>{r.matches ? 'Matches' : formatNumber(r.difference)}</td><td>{r.lastRegular ? `${formatNumber(r.lastRegular.counted)} · ${r.lastRegular.decision}` : 'None'}</td><td>{new Date(r.countedAt).toLocaleString()}</td></tr>)}</tbody></table>{!spotChecks.length ? <div className="empty-state">{loading ? 'Loading spot checks...' : 'No auditor spot checks found.'}</div> : null}</div></div> : null}
    {tab === 'mine' ? <div className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Count #</th><th>Item</th><th>Location</th><th>Counted</th><th>Submitted</th><th>Status</th><th>Decision note</th></tr></thead><tbody>{mine.map((r) => <tr key={r.serverSeq}><td className="mono">{r.serverSeq}</td><td>{r.itemCode}</td><td>{r.locationCode}</td><td>{formatNumber(r.counted)}</td><td>{new Date(r.countedAt).toLocaleString()}</td><td><StatusBadge status={r.status}/></td><td>{r.note || '—'}</td></tr>)}</tbody></table>{!mine.length ? <div className="empty-state">{loading ? 'Loading submitted counts...' : 'You have not submitted any stock counts.'}</div> : null}</div></div> : null}
    {sheetOpen ? <Modal title="Create stock count sheet" onClose={() => setSheetOpen(false)}><form className="auth-form" onSubmit={createSheet}><div className="form-grid"><div className="field"><label>Location</label><select className="select" required value={draft.warehouseId} onChange={(e) => setDraft((d) => ({ ...d, warehouseId: e.target.value }))}><option value="">Select location</option>{options.places.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}</select></div><div className="field"><label>Sheet title</label><input className="input" required minLength={3} maxLength={80} value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} placeholder="e.g. Month-end warehouse count"/></div><div className="field"><label>Due date</label><input className="input" type="date" min={today()} required value={draft.dueDate} onChange={(e) => setDraft((d) => ({ ...d, dueDate: e.target.value }))}/></div><div className="field"><label>Assign to (optional)</label><select className="select" value={draft.assignedTo} onChange={(e) => setDraft((d) => ({ ...d, assignedTo: e.target.value }))}><option value="">Anyone at this location</option>{options.people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></div></div><p className="muted">Leave item selection empty to include active products that have stock movements at the selected location. Count sheets track progress only; they do not change stock.</p><div className="modal-footer"><button type="button" className="btn" onClick={() => setSheetOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={busy || !options.places.length}>{busy ? 'Creating...' : 'Create count sheet'}</button></div></form></Modal> : null}
  </div>;
}
