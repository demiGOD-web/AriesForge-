import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeftRight, Plus, RefreshCw, ShieldCheck, Warehouse as WarehouseIcon } from 'lucide-react';
import { ApiError } from '../api/client';
import { inventoryApi, lotsApi, productsApi, transfersApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber, StatusBadge } from '../components/StatusBadge';
import type { Product, StockLot, StockRow, StockTransfer, Warehouse } from '../types/api';

type Tab = 'stock' | 'transfers' | 'lots';
export function InventoryPage() {
  const [tab, setTab] = useState<Tab>('stock');
  const [rows, setRows] = useState<StockRow[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [transfers, setTransfers] = useState<StockTransfer[]>([]);
  const [lots, setLots] = useState<StockLot[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [movementOpen, setMovementOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [receiving, setReceiving] = useState<StockTransfer | null>(null);
  const [movement, setMovement] = useState({ warehouseId: '', productId: '', variantId: '', movementType: 'RECEIPT' as 'RECEIPT' | 'ISSUE' | 'ADJUSTMENT' | 'OPENING', quantity: '', unitCost: '', reference: '', notes: '', expiryAt: '', supplierLot: '' });
  const [transferDraft, setTransferDraft] = useState({ fromWarehouseId: '', toWarehouseId: '', productId: '', variantId: '', qty: '', notes: '' });
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [discrepancyNote, setDiscrepancyNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [stockData, whData, productData, transferData, lotData] = await Promise.all([
        inventoryApi.listStock(), inventoryApi.listWarehouses(), productsApi.list(false), transfersApi.list(), lotsApi.list({ status: 'all' }),
      ]);
      setRows(stockData); setWarehouses(whData); setProducts(productData); setTransfers(transferData); setLots(lotData);
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load inventory.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      const whId = r.warehouse?.id || r.warehouseId || '';
      if (warehouseFilter !== 'ALL' && whId !== warehouseFilter) return false;
      return !q || [r.product?.name || '', r.product?.sku || '', r.warehouse?.name || '', r.variant?.label || ''].some((v) => v.toLowerCase().includes(q));
    });
  }, [rows, warehouseFilter, search]);
  const selectedProduct = products.find((p) => p.id === movement.productId);
  const transferProduct = products.find((p) => p.id === transferDraft.productId);

  async function submitMovement(e: FormEvent) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await inventoryApi.createMovement({ warehouseId: movement.warehouseId, productId: movement.productId, variantId: movement.variantId || undefined, movementType: movement.movementType, quantity: movement.quantity, unitCost: movement.unitCost || undefined, reference: movement.reference || undefined, notes: movement.notes || undefined, expiryAt: movement.expiryAt ? new Date(`${movement.expiryAt}T00:00:00.000Z`).toISOString() : undefined, supplierLot: movement.supplierLot || undefined });
      setMovementOpen(false); setMovement({ warehouseId: '', productId: '', variantId: '', movementType: 'RECEIPT', quantity: '', unitCost: '', reference: '', notes: '', expiryAt: '', supplierLot: '' }); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not post stock movement.'); }
    finally { setSaving(false); }
  }
  async function submitTransfer(e: FormEvent) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      await transfersApi.send({ fromWarehouseId: transferDraft.fromWarehouseId, toWarehouseId: transferDraft.toWarehouseId, lines: [{ productId: transferDraft.productId, variantId: transferDraft.variantId || undefined, qty: Number(transferDraft.qty) }], notes: transferDraft.notes || undefined });
      setTransferOpen(false); setTransferDraft({ fromWarehouseId: '', toWarehouseId: '', productId: '', variantId: '', qty: '', notes: '' }); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not send transfer.'); }
    finally { setSaving(false); }
  }
  async function openReceive(t: StockTransfer) {
    setError('');
    try { const detail = await transfersApi.get(t.id); setReceiving(detail); setReceiveQty(Object.fromEntries((detail.lines || []).map((l) => [l.id, String(l.qtySent)]))); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load transfer details.'); }
  }
  async function receiveTransfer(e: FormEvent) {
    e.preventDefault(); if (!receiving) return; setSaving(true); setError('');
    const lines = (receiving.lines || []).map((line) => ({ lineId: line.id, qtyReceived: receiveQty[line.id] === undefined ? Number(line.qtySent) : Number(receiveQty[line.id]) }));
    const short = lines.some((line) => line.qtyReceived < Number(receiving.lines?.find((l) => l.id === line.lineId)?.qtySent || 0));
    try { await transfersApi.receive(receiving.id, { lines, ...(short ? { discrepancyNote } : {}) }); setReceiving(null); setReceiveQty({}); setDiscrepancyNote(''); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not receive transfer.'); }
    finally { setSaving(false); }
  }
  async function resolveTransfer(t: StockTransfer, resolution: 'WRITTEN_OFF' | 'RETURNED') {
    const note = window.prompt(resolution === 'WRITTEN_OFF' ? `Explain why the missing quantity on ${t.no} is being written off:` : `Explain how the missing quantity on ${t.no} was returned:`);
    if (!note?.trim()) return;
    setError(''); try { await transfersApi.resolve(t.id, resolution, note.trim()); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not resolve transfer discrepancy.'); }
  }
  async function changeLotQuality(lot: StockLot, quality: StockLot['quality']) {
    const note = quality === 'RELEASED' ? undefined : window.prompt(`Reason for ${quality.toLowerCase()} lot ${lot.no}:`);
    if (quality !== 'RELEASED' && !note?.trim()) return;
    setError(''); try { await lotsApi.setQuality(lot.id, quality, note || undefined); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update lot quality.'); }
  }

  return <div>
    <div className="page-header"><div><h1 className="page-title">Inventory</h1><p className="page-subtitle">Stock ledger, inter-location transfers and batch traceability.</p></div><div className="toolbar"><button className="btn" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/><span>Refresh</span></button>{tab === 'stock' ? <button className="btn btn-primary" onClick={() => setMovementOpen(true)}><Plus size={15}/> Stock movement</button> : null}{tab === 'transfers' ? <button className="btn btn-primary" onClick={() => setTransferOpen(true)}><ArrowLeftRight size={15}/> New transfer</button> : null}</div></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}
    <div className="toolbar" style={{ marginBottom: 16 }}><button className={`btn ${tab === 'stock' ? 'btn-primary' : ''}`} onClick={() => setTab('stock')}><WarehouseIcon size={15}/> Stock levels</button><button className={`btn ${tab === 'transfers' ? 'btn-primary' : ''}`} onClick={() => setTab('transfers')}><ArrowLeftRight size={15}/> Transfers</button><button className={`btn ${tab === 'lots' ? 'btn-primary' : ''}`} onClick={() => setTab('lots')}><ShieldCheck size={15}/> Lots &amp; expiry</button></div>
    {tab === 'stock' ? <div className="card"><div className="card-header"><div className="toolbar"><input className="input search-input" placeholder="Search item, SKU, location..." value={search} onChange={(e) => setSearch(e.target.value)}/><select className="select" value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}><option value="ALL">All locations</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}</select></div><span className="muted">{filtered.length} rows</span></div><div className="table-wrap">{filtered.length === 0 ? <div className="empty-state">{loading ? 'Loading stock...' : 'No stock balances found.'}</div> : <table className="data-table"><thead><tr><th>Location</th><th>SKU</th><th>Item</th><th>Variant</th><th className="text-right">Quantity</th><th>Unit</th></tr></thead><tbody>{filtered.map((r, idx) => <tr key={r.id || `${r.warehouseId}-${r.productId}-${r.variantId || idx}`}><td>{r.warehouse?.name || r.warehouseId || '—'}</td><td className="mono">{r.product?.sku || '—'}</td><td>{r.product?.name || r.productId || '—'}</td><td>{r.variant?.label || '—'}</td><td className="text-right">{formatNumber(r.quantity)}</td><td>{r.product?.unit || '—'}</td></tr>)}</tbody></table>}</div></div> : null}
    {tab === 'transfers' ? <div className="card"><div className="table-wrap">{transfers.length === 0 ? <div className="empty-state">{loading ? 'Loading transfers...' : 'No transfers recorded.'}</div> : <table className="data-table"><thead><tr><th>Transfer</th><th>From</th><th>To</th><th>Sent</th><th>Status</th><th>Discrepancy</th><th>Action</th></tr></thead><tbody>{transfers.map((t) => <tr key={t.id}><td className="mono">{t.no}</td><td>{t.from?.name || t.fromWarehouseId}</td><td>{t.to?.name || t.toWarehouseId}</td><td>{new Date(t.sentAt).toLocaleDateString()}</td><td><StatusBadge status={t.status}/></td><td>{t.discrepancy === 'OPEN' ? <StatusBadge status="OPEN"/> : '—'}</td><td>{t.status === 'IN_TRANSIT' ? <button className="btn btn-sm btn-primary" onClick={() => void openReceive(t)}>Receive</button> : t.discrepancy === 'OPEN' ? <div className="toolbar"><button className="btn btn-sm" onClick={() => void resolveTransfer(t, 'WRITTEN_OFF')}>Write off</button><button className="btn btn-sm" onClick={() => void resolveTransfer(t, 'RETURNED')}>Return missing</button></div> : '—'}</td></tr>)}</tbody></table>}</div></div> : null}
    {tab === 'lots' ? <div className="card"><div className="table-wrap">{lots.length === 0 ? <div className="empty-state">{loading ? 'Loading lots...' : 'No stock lots found. Lot records are created by receipts, production and transfers for lot-tracked items.'}</div> : <table className="data-table"><thead><tr><th>Lot</th><th>Item</th><th>Location</th><th>Supplier lot</th><th>Expiry</th><th className="text-right">Balance</th><th>Quality</th><th>Action</th></tr></thead><tbody>{lots.map((l) => <tr key={l.id}><td className="mono">{l.no}</td><td>{l.product?.name || l.productId}{l.variant?.label ? ` — ${l.variant.label}` : ''}</td><td>{l.warehouse?.name || l.warehouseId}</td><td>{l.supplierLot || l.supplierRef || '—'}</td><td>{l.expiryAt ? new Date(l.expiryAt).toLocaleDateString() : '—'}{l.expired ? <StatusBadge status="EXPIRED"/> : null}</td><td className="text-right">{formatNumber(l.quantity)}</td><td><StatusBadge status={l.quality}/></td><td><div className="toolbar">{l.quality === 'RELEASED' ? <button className="btn btn-sm" onClick={() => void changeLotQuality(l, 'HOLD')}>Hold</button> : l.quality === 'HOLD' ? <button className="btn btn-sm" onClick={() => void changeLotQuality(l, 'RELEASED')}>Release</button> : null}{l.quality !== 'REJECTED' ? <button className="btn btn-sm" onClick={() => void changeLotQuality(l, 'REJECTED')}>Reject</button> : null}</div></td></tr>)}</tbody></table>}</div></div> : null}

    {movementOpen ? <Modal title="Post stock movement" onClose={() => setMovementOpen(false)}><form className="auth-form" onSubmit={submitMovement}><div className="form-grid"><div className="field"><label>Location</label><select className="select" required value={movement.warehouseId} onChange={(e) => setMovement((d) => ({ ...d, warehouseId: e.target.value }))}><option value="">Select location</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div><div className="field"><label>Movement type</label><select className="select" value={movement.movementType} onChange={(e) => setMovement((d) => ({ ...d, movementType: e.target.value as typeof d.movementType }))}><option value="RECEIPT">Receipt</option><option value="ISSUE">Issue</option><option value="ADJUSTMENT">Positive adjustment</option><option value="OPENING">Opening balance</option></select></div><div className="field"><label>Item</label><select className="select" required value={movement.productId} onChange={(e) => setMovement((d) => ({ ...d, productId: e.target.value, variantId: '' }))}><option value="">Select item</option>{products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}</select></div>{selectedProduct?.variants?.length ? <div className="field"><label>Variant / size</label><select className="select" required value={movement.variantId} onChange={(e) => setMovement((d) => ({ ...d, variantId: e.target.value }))}><option value="">Select size</option>{selectedProduct.variants.filter((v) => v.isActive !== false).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div> : null}<div className="field"><label>Quantity</label><input className="input" required type="number" min="0.000001" step="any" value={movement.quantity} onChange={(e) => setMovement((d) => ({ ...d, quantity: e.target.value }))}/></div><div className="field"><label>Unit cost (optional)</label><input className="input" type="number" min="0" step="any" value={movement.unitCost} onChange={(e) => setMovement((d) => ({ ...d, unitCost: e.target.value }))}/></div><div className="field"><label>Reference</label><input className="input" value={movement.reference} onChange={(e) => setMovement((d) => ({ ...d, reference: e.target.value }))}/></div>{selectedProduct?.tracksLots && movement.movementType !== 'ISSUE' ? <><div className="field"><label>Expiry date</label><input className="input" type="date" value={movement.expiryAt} onChange={(e) => setMovement((d) => ({ ...d, expiryAt: e.target.value }))}/></div><div className="field"><label>Supplier lot number</label><input className="input" value={movement.supplierLot} onChange={(e) => setMovement((d) => ({ ...d, supplierLot: e.target.value }))}/></div></> : null}<div className="field"><label>Notes</label><input className="input" value={movement.notes} onChange={(e) => setMovement((d) => ({ ...d, notes: e.target.value }))}/></div></div>{selectedProduct?.tracksLots && movement.movementType === 'ISSUE' ? <p className="muted">The backend allocates issues from the earliest-expiring usable lots first.</p> : null}<div className="modal-footer"><button type="button" className="btn" onClick={() => setMovementOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={saving}>{saving ? 'Posting...' : 'Post movement'}</button></div></form></Modal> : null}
    {transferOpen ? <Modal title="Send stock transfer" onClose={() => setTransferOpen(false)}><form className="auth-form" onSubmit={submitTransfer}><div className="form-grid"><div className="field"><label>From location</label><select className="select" required value={transferDraft.fromWarehouseId} onChange={(e) => setTransferDraft((d) => ({ ...d, fromWarehouseId: e.target.value }))}><option value="">Select source</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div><div className="field"><label>To location</label><select className="select" required value={transferDraft.toWarehouseId} onChange={(e) => setTransferDraft((d) => ({ ...d, toWarehouseId: e.target.value }))}><option value="">Select destination</option>{warehouses.filter((w) => w.id !== transferDraft.fromWarehouseId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div><div className="field"><label>Item</label><select className="select" required value={transferDraft.productId} onChange={(e) => setTransferDraft((d) => ({ ...d, productId: e.target.value, variantId: '' }))}><option value="">Select item</option>{products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}</select></div>{transferProduct?.variants?.length ? <div className="field"><label>Variant / size</label><select className="select" required value={transferDraft.variantId} onChange={(e) => setTransferDraft((d) => ({ ...d, variantId: e.target.value }))}><option value="">Select size</option>{transferProduct.variants.filter((v) => v.isActive !== false).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div> : null}<div className="field"><label>Quantity</label><input className="input" required type="number" min="0.000001" step="any" value={transferDraft.qty} onChange={(e) => setTransferDraft((d) => ({ ...d, qty: e.target.value }))}/></div><div className="field"><label>Notes</label><input className="input" value={transferDraft.notes} onChange={(e) => setTransferDraft((d) => ({ ...d, notes: e.target.value }))}/></div></div><p className="muted">Stock is deducted from the source when sent and added to the destination only when received. Lot-tracked stock retains its batch traceability.</p><div className="modal-footer"><button type="button" className="btn" onClick={() => setTransferOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={saving}>{saving ? 'Sending...' : 'Send transfer'}</button></div></form></Modal> : null}
    {receiving ? <Modal title={`Receive transfer ${receiving.no}`} onClose={() => setReceiving(null)}><form className="auth-form" onSubmit={receiveTransfer}><p className="muted">Enter the quantity that actually arrived. Leave quantities unchanged to receive everything in full.</p>{(receiving.lines || []).map((line) => <div className="field" key={line.id}><label>{line.product?.name || line.productId}{line.variant?.label ? ` — ${line.variant.label}` : ''} (sent: {formatNumber(line.qtySent)})</label><input className="input" type="number" required min="0" max={Number(line.qtySent)} step="any" value={receiveQty[line.id] ?? String(line.qtySent)} onChange={(e) => setReceiveQty((d) => ({ ...d, [line.id]: e.target.value }))}/></div>)}<div className="field"><label>Discrepancy note (required if short)</label><textarea className="input" rows={2} value={discrepancyNote} onChange={(e) => setDiscrepancyNote(e.target.value)}/></div><div className="modal-footer"><button type="button" className="btn" onClick={() => setReceiving(null)}>Cancel</button><button className="btn btn-primary" disabled={saving}>{saving ? 'Receiving...' : 'Confirm receipt'}</button></div></form></Modal> : null}
  </div>;
}
