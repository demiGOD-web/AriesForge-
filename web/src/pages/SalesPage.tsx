import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ClipboardList, Plus, RefreshCw, ShoppingCart, Store, Undo2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { productsApi, salesApi, allSaleCustomers, tillStock, quoteSale, type CustomerRecord, type SaleRecord, type SaleReturnRecord, type TillRecord, type TillSessionRecord } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber, StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import type { Product } from '../types/api';

type Tab = 'pos' | 'sales' | 'returns' | 'tills';
type CartLine = { productId: string; variantId?: string; name: string; quantity: number; unitPrice: number; discountPercent?: number };
const money = (n: number | string | null | undefined, currency = '') => `${currency ? `${currency} ` : ''}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function SalesPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>(user?.role === 'ACCOUNTANT' ? 'sales' : 'pos');
  const [products, setProducts] = useState<Product[]>([]);
  const [stock, setStock] = useState<Array<{ productId: string; variantId: string | null; quantity: number }>>([]);
  const [tills, setTills] = useState<TillRecord[]>([]);
  const [sessions, setSessions] = useState<TillSessionRecord[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [returns, setReturns] = useState<SaleReturnRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [activeSession, setActiveSession] = useState<TillSessionRecord | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [search, setSearch] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER' | 'ACCOUNT'>('CASH');
  const [paymentRef, setPaymentRef] = useState('');
  const [tillId, setTillId] = useState('');
  const [openingFloat, setOpeningFloat] = useState('0');
  const [countedCash, setCountedCash] = useState('');
  const [countedCard, setCountedCard] = useState('');
  const [countedTransfer, setCountedTransfer] = useState('');
  const [countedOther, setCountedOther] = useState('');
  const [countedMobile, setCountedMobile] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [returnSale, setReturnSale] = useState<SaleRecord | null>(null);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [returnExpiry, setReturnExpiry] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnMethod, setReturnMethod] = useState<'CASH' | 'CARD' | 'TRANSFER' | 'MOBILE' | 'OTHER' | 'ACCOUNT'>('CASH');
  const [returnDisposition, setReturnDisposition] = useState<'RESTOCK' | 'WASTE'>('RESTOCK');
  const [openSessionModal, setOpenSessionModal] = useState(false);
  const [closeSessionModal, setCloseSessionModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const isManager = user?.role === 'OWNER' || user?.role === 'ADMIN' || user?.role === 'MANAGER';
  const canTakeReturns = isManager;
  const canSell = user?.role !== 'ACCOUNTANT';

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [p, s, t, ss, , c, r] = await Promise.all([
        productsApi.list(false), salesApi.list(), salesApi.tills(), salesApi.sessions(), Promise.resolve(null), allSaleCustomers(), user?.role === 'STAFF' ? Promise.resolve([] as SaleReturnRecord[]) : salesApi.returns(),
      ]);
      setProducts(p.filter((x) => x.kind === 'PRODUCT')); setSales(s); setTills(t); setSessions(ss); setCustomers(c); setReturns(r);
      const openOnes = ss.filter((x) => x.status === 'OPEN') as Array<TillSessionRecord & { openedBy?: string }>;
      setActiveSession((old) => openOnes.find((x) => x.id === old?.id) || openOnes.find((x) => x.openedBy === user?.id) || null);
      setSessions(ss);
      const open = openOnes.find((x) => x.openedBy === user?.id);
      if (!tillId && open) setTillId(open.tillId);
      else if (!tillId && t[0]) setTillId(t[0].id);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not load sales workspace.'); }
    finally { setLoading(false); }
  }, [tillId]);
  useEffect(() => { void load(); }, [load]);

  const stockByKey = useMemo(() => new Map(stock.map((r) => [`${r.productId}|${r.variantId || ''}`, r.quantity])), [stock]);
  const currentTill = tills.find((t) => t.id === (activeSession?.tillId || tillId));
  const [tendered, setTendered] = useState('');
  const [quote, setQuote] = useState<{ total: string; taxTotal: string; currencyCode: string } | null>(null);
  const saleLines = () => cart.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, ...(isManager && Number(l.discountPercent || 0) > 0 ? { discountPercent: Number(l.discountPercent) } : {}) }));
  useEffect(() => {
    let live = true;
    setStock([]);
    if (currentTill && canSell) tillStock(currentTill.id).then((r) => { if (live) setStock(r); }).catch((e) => { if (live) setError(e instanceof ApiError ? e.message : 'Could not load till stock.'); });
    return () => { live = false; };
  }, [currentTill?.id, sales, returns, canSell]);
  useEffect(() => {
    let live = true;
    setQuote(null);
    if (!activeSession || !cart.length) return;
    const timer = setTimeout(() => { quoteSale({ sessionId: activeSession.id, customerId: customerId || undefined, lines: saleLines(), payments: [] }).then((q) => { if (live) { setQuote(q); setError(''); } }).catch((e) => { if (live) setError(e instanceof ApiError ? e.message : 'Could not price the cart.'); }); }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [cart, activeSession?.id, customerId]);
  const availableProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.flatMap((p) => {
      const variants = (p.variants || []).filter((v) => v.isActive !== false);
      const choices = variants.length ? variants.map((v) => ({ id: v.id, label: v.label, price: Number(v.price ?? p.unitPrice ?? 0) })) : [{ id: '', label: '', price: Number(p.unitPrice || 0) }];
      return choices.filter((v) => {
        const qty = stockByKey.get(`${p.id}|${v.id}`) ?? 0;
        return qty > 0 && v.price > 0 && (!q || `${p.name} ${p.sku} ${v.label}`.toLowerCase().includes(q));
      }).map((v) => ({ product: p, variantId: v.id, label: v.label, price: v.price, qty: stockByKey.get(`${p.id}|${v.id}`) ?? 0 }));
    });
  }, [products, search, stockByKey]);
  const total = cart.reduce((n, l) => n + l.quantity * l.unitPrice * (1 - Number(l.discountPercent || 0) / 100), 0);
  const currency = activeSession ? (sales.find((s) => s.session?.id === activeSession.id)?.currencyCode || '') : '';

  function addToCart(p: Product, variantId: string | undefined, variantLabel: string, price: number) {
    setCart((old) => { const found = old.find((l) => l.productId === p.id && (l.variantId || '') === (variantId || '')); if (found) return old.map((l) => l === found ? { ...l, quantity: l.quantity + 1 } : l); return [...old, { productId: p.id, variantId, name: `${p.name}${variantLabel ? ` — ${variantLabel}` : ''}`, quantity: 1, unitPrice: price }]; });
  }
  async function submitSale(e: FormEvent) {
    e.preventDefault(); if (!activeSession || !cart.length || !quote) return; setSaving(true); setError('');
    try {
      await salesApi.create({ sessionId: activeSession.id, customerId: customerId || undefined, lines: cart.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, ...(isManager && Number(l.discountPercent || 0) > 0 ? { discountPercent: Number(l.discountPercent) } : {}) })), payments: [{ method: paymentMethod, amount: paymentMethod === 'CASH' && tendered ? Number(tendered) : Number(quote.total), reference: paymentRef || undefined }] });
      setCart([]); setTendered(''); setCustomerId(''); setPaymentRef(''); await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Sale could not be recorded.'); }
    finally { setSaving(false); }
  }
  async function openTillSession(e: FormEvent) {
    e.preventDefault(); setSaving(true); setError('');
    try { await salesApi.openSession({ tillId, openingFloat: Number(openingFloat) }); setOpenSessionModal(false); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not open till session.'); }
    finally { setSaving(false); }
  }
  async function closeTillSession(e: FormEvent) {
    e.preventDefault(); if (!activeSession) return; setSaving(true); setError('');
    const counts = [ ['CASH', countedCash], ['CARD', countedCard], ['TRANSFER', countedTransfer], ['MOBILE', countedMobile], ['OTHER', countedOther] ] as const;
    try { await salesApi.closeSession(activeSession.id, { counts: counts.filter((x) => x[1] !== '').map((x) => ({ method: x[0], counted: Number(x[1]) })), notes: closeNotes || undefined }); setCloseSessionModal(false); setCart([]); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not close till session.'); }
    finally { setSaving(false); }
  }
  async function submitReturn(e: FormEvent) {
    e.preventDefault(); if (!returnSale || !activeSession) return; setSaving(true); setError('');
    const lines = returnSale.lines.filter((l) => Number(returnQty[l.id] || 0) > 0).map((l) => ({ saleLineId: l.id, quantity: Number(returnQty[l.id]), disposition: returnDisposition, ...(returnExpiry[l.id] ? { expiryAt: new Date(`${returnExpiry[l.id]}T00:00:00.000Z`).toISOString() } : {}) }));
    try { await salesApi.createReturn({ saleId: returnSale.id, sessionId: activeSession.id, reason: returnReason.trim(), refundMethod: returnMethod, lines }); setReturnSale(null); setReturnQty({}); setReturnExpiry({}); setReturnReason(''); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not process return.'); }
    finally { setSaving(false); }
  }

  return <div>
    <div className="page-header"><div><h1 className="page-title">Sales & Point of Sale</h1><p className="page-subtitle">Counter sales, customer payments, returns and cashier reconciliation.</p></div><div className="toolbar"><button className="btn" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/><span>Refresh</span></button>{!activeSession ? (canSell ? <button className="btn btn-primary" onClick={() => setOpenSessionModal(true)} disabled={!tills.length}><Plus size={15}/>Open till</button> : null) : (canSell ? <button className="btn" onClick={() => setCloseSessionModal(true)}>Close till session</button> : null)}</div></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}
    {canSell && sessions.some((x) => x.status === 'OPEN') ? <div className="field"><label>Selling on</label><select className="select" value={activeSession?.id || ''} onChange={(e) => { setCart([]); setActiveSession(sessions.find((x) => x.id === e.target.value) || null); }}><option value="">Choose an open till session</option>{sessions.filter((x) => x.status === 'OPEN').map((x) => <option key={x.id} value={x.id}>{tills.find((t) => t.id === x.tillId)?.name || x.tillId} · {x.no}{(x as { openedBy?: string }).openedBy === user?.id ? ' (yours)' : ''}</option>)}</select></div> : null}
    {quote && tab === 'pos' ? <div className="alert alert-ok">Total due: <strong>{money(quote.total, quote.currencyCode)}</strong> (tax {money(quote.taxTotal)}){paymentMethod === 'CASH' ? <> · <input className="input" type="number" step="any" placeholder="Cash handed over" value={tendered} onChange={(e) => setTendered(e.target.value)} />{Number(tendered) > Number(quote.total) ? <strong> Change: {money(Number(tendered) - Number(quote.total), quote.currencyCode)}</strong> : null}</> : null}</div> : null}
    <div className="toolbar" style={{ marginBottom: 16 }}>
      {([...(canSell ? [['pos', ShoppingCart, 'Point of Sale'] as const] : []), ['sales', ClipboardList, 'Sales history'] as const, ['returns', Undo2, 'Returns'] as const, ['tills', Store, 'Till sessions'] as const]).map(([key, Icon, label]) => <button key={key} className={`btn ${tab === key ? 'btn-primary' : ''}`} onClick={() => setTab(key)}><Icon size={15}/>{label}</button>)}
    </div>
    {tab === 'pos' && canSell ? <div className="grid-2">
      <section className="card"><div className="card-header"><div><h2>Sellable products</h2><p className="muted">Only active products with a price and available stock at the selected till location.</p></div></div><div className="field"><input className="input" placeholder="Search SKU, product or size…" value={search} onChange={(e) => setSearch(e.target.value)}/></div><div className="pos-product-grid">{availableProducts.map((x) => <button type="button" className="pos-product" key={`${x.product.id}-${x.variantId}`} disabled={!activeSession} onClick={() => addToCart(x.product, x.variantId || undefined, x.label, x.price)}><strong>{x.product.name}</strong><span>{x.label || x.product.sku}</span><b>{money(x.price)}</b><small>Available: {formatNumber(x.qty)}</small></button>)}{!availableProducts.length ? <div className="empty-state">{loading ? 'Loading products…' : 'No sellable stock found for this till location.'}</div> : null}</div></section>
      <section className="card"><div className="card-header"><div><h2>Current sale</h2><p className="muted">{activeSession ? `Session ${activeSession.no} · ${currentTill?.name || 'Till'}` : 'Open a till session to start selling.'}</p></div><StatusBadge status={activeSession ? 'OPEN' : 'CLOSED'}/></div>
        {cart.length ? <form onSubmit={submitSale}><div className="table-wrap"><table className="data-table"><thead><tr><th>Item</th><th>Qty</th>{isManager ? <th>Discount %</th> : null}<th className="text-right">Amount</th><th/></tr></thead><tbody>{cart.map((l) => <tr key={`${l.productId}-${l.variantId || ''}`}><td>{l.name}<small className="muted">{money(l.unitPrice)} each</small></td><td><input className="input" style={{ width: 76 }} type="number" min="1" step="any" value={l.quantity} onChange={(e) => setCart((old) => old.map((x) => x === l ? { ...x, quantity: Math.max(1, Number(e.target.value)) } : x))}/></td>{isManager ? <td><input className="input" style={{ width: 76 }} type="number" min="0" max="100" step="0.01" value={l.discountPercent || ''} onChange={(e) => setCart((old) => old.map((x) => x === l ? { ...x, discountPercent: Math.min(100, Math.max(0, Number(e.target.value))) } : x))}/></td> : null}<td className="text-right">{money(l.quantity * l.unitPrice * (1 - Number(l.discountPercent || 0) / 100))}</td><td><button type="button" className="btn btn-sm" onClick={() => setCart((old) => old.filter((x) => x !== l))}>×</button></td></tr>)}</tbody></table></div><div className="field"><label>Customer (required for account sales)</label><select className="select" value={customerId} onChange={(e) => setCustomerId(e.target.value)}><option value="">Walk-in customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name || c.code || c.id}</option>)}</select></div><div className="form-grid"><div className="field"><label>Payment method</label><select className="select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}><option value="CASH">Cash</option><option value="TRANSFER">Bank transfer</option><option value="CARD">Card / POS terminal</option><option value="MOBILE">Mobile payment</option><option value="OTHER">Other</option><option value="ACCOUNT">Customer account</option></select></div><div className="field"><label>Payment reference (optional)</label><input className="input" value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} placeholder="Terminal / transfer reference"/></div></div><div className="pos-total"><span>Total due</span><strong>{money(total, currency)}</strong></div><button className="btn btn-primary" style={{ width: '100%' }} disabled={!activeSession || saving}>{saving ? 'Recording sale…' : 'Complete sale'}</button></form> : <div className="empty-state">Add products to begin a sale.</div>}
      </section>
    </div> : null}
    {tab === 'sales' ? <section className="card"><div className="table-wrap">{sales.length ? <table className="data-table"><thead><tr><th>Receipt</th><th>Date</th><th>Items</th><th>Payment</th><th className="text-right">Total</th><th>Action</th></tr></thead><tbody>{sales.map((s) => <tr key={s.id}><td className="mono">{s.no}</td><td>{new Date(s.soldAt).toLocaleString()}</td><td>{s.lines?.length || 0}</td><td>{(s.payments || []).map((p) => p.method).join(', ') || '—'}</td><td className="text-right">{money(s.total, s.currencyCode)}</td><td>{canTakeReturns && activeSession ? <button className="btn btn-sm" onClick={() => { setReturnSale(s); setReturnQty({}); }}>Return items</button> : '—'}</td></tr>)}</tbody></table> : <div className="empty-state">{loading ? 'Loading sales…' : 'No sales recorded yet.'}</div>}</div></section> : null}
    {tab === 'returns' ? <section className="card"><div className="table-wrap">{returns.length ? <table className="data-table"><thead><tr><th>Return</th><th>Date</th><th>Reason</th><th>Refund method</th><th className="text-right">Refund</th></tr></thead><tbody>{returns.map((r) => <tr key={r.id}><td className="mono">{r.no}</td><td>{new Date(r.createdAt).toLocaleString()}</td><td>{r.reason}</td><td>{r.refundMethod}</td><td className="text-right">{money(r.refundTotal)}</td></tr>)}</tbody></table> : <div className="empty-state">{loading ? 'Loading returns…' : 'No returns recorded.'}</div>}</div></section> : null}
    {tab === 'tills' ? <section className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Session</th><th>Till</th><th>Opened</th><th>Opening float</th><th>Status</th><th>Sales</th></tr></thead><tbody>{sessions.map((s) => <tr key={s.id}><td className="mono">{s.no}</td><td>{s.till?.name || tills.find((t) => t.id === s.tillId)?.name || s.tillId}</td><td>{new Date(s.openedAt).toLocaleString()}</td><td>{money(s.openingFloat)}</td><td><StatusBadge status={s.status}/></td><td>{s.summary?.sales ?? '—'}</td></tr>)}</tbody></table>{!sessions.length ? <div className="empty-state">No till sessions found.</div> : null}</div></section> : null}

    {openSessionModal ? <Modal title="Open till session" onClose={() => setOpenSessionModal(false)}><form className="auth-form" onSubmit={openTillSession}><div className="field"><label>Till</label><select className="select" required value={tillId} onChange={(e) => setTillId(e.target.value)}><option value="">Select till</option>{tills.filter((t) => t.isActive).map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}</select></div><div className="field"><label>Opening cash float</label><input className="input" type="number" min="0" step="any" required value={openingFloat} onChange={(e) => setOpeningFloat(e.target.value)}/></div><div className="modal-footer"><button type="button" className="btn" onClick={() => setOpenSessionModal(false)}>Cancel</button><button className="btn btn-primary" disabled={saving}>{saving ? 'Opening…' : 'Open session'}</button></div></form></Modal> : null}
    {closeSessionModal && activeSession ? <Modal title={`Close till session ${activeSession.no}`} onClose={() => setCloseSessionModal(false)}><form className="auth-form" onSubmit={closeTillSession}><p className="muted">Enter the physical counts for payment methods used during this session. The backend checks them against recorded sales, refunds and cash movements.</p>{[['Cash', countedCash, setCountedCash], ['Card', countedCard, setCountedCard], ['Transfer', countedTransfer, setCountedTransfer], ['Mobile', countedMobile, setCountedMobile], ['Other', countedOther, setCountedOther]].map(([label, value, setter]) => <div className="field" key={String(label)}><label>{String(label)} counted</label><input className="input" type="number" min="0" step="any" value={String(value)} onChange={(e) => (setter as (v: string) => void)(e.target.value)}/></div>)}<div className="field"><label>Variance explanation (required when counts differ)</label><textarea className="input" rows={2} value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)}/></div><div className="modal-footer"><button type="button" className="btn" onClick={() => setCloseSessionModal(false)}>Cancel</button><button className="btn btn-primary" disabled={saving}>{saving ? 'Closing…' : 'Close session'}</button></div></form></Modal> : null}
    {returnSale ? <Modal title={`Return from ${returnSale.no}`} onClose={() => setReturnSale(null)}><form className="auth-form" onSubmit={submitReturn}><p className="muted">Only quantities not previously returned can be refunded. Refunds are paid from an open session.</p>{returnSale.lines.map((l) => <div className="field" key={l.id}><label>{l.productName}{l.variantLabel ? ` — ${l.variantLabel}` : ''} · sold {formatNumber(l.quantity)} · {money(l.lineTotal, returnSale.currencyCode)}</label><input className="input" type="number" min="0" max={Number(l.quantity)} step="any" value={returnQty[l.id] || ''} onChange={(e) => setReturnQty((old) => ({ ...old, [l.id]: e.target.value }))} placeholder="Quantity to return"/>{returnDisposition === 'RESTOCK' ? <input className="input" type="date" aria-label={`Expiry date for ${l.productName}`} value={returnExpiry[l.id] || ''} onChange={(e) => setReturnExpiry((old) => ({ ...old, [l.id]: e.target.value }))} /> : null}</div>)}<div className="field"><label>Reason</label><textarea className="input" required rows={2} value={returnReason} onChange={(e) => setReturnReason(e.target.value)}/></div><div className="form-grid"><div className="field"><label>Refund method</label><select className="select" value={returnMethod} onChange={(e) => setReturnMethod(e.target.value as typeof returnMethod)}><option value="CASH">Cash</option><option value="TRANSFER">Transfer</option><option value="CARD">Card</option><option value="MOBILE">Mobile</option><option value="OTHER">Other</option><option value="ACCOUNT">Customer account credit</option></select></div><div className="field"><label>Returned goods disposition</label><select className="select" value={returnDisposition} onChange={(e) => setReturnDisposition(e.target.value as typeof returnDisposition)}><option value="RESTOCK">Restock</option><option value="WASTE">Write off / waste</option></select></div></div><div className="modal-footer"><button type="button" className="btn" onClick={() => setReturnSale(null)}>Cancel</button><button className="btn btn-primary" disabled={saving || !Object.values(returnQty).some((v) => Number(v) > 0)}>{saving ? 'Processing…' : 'Process return'}</button></div></form></Modal> : null}
  </div>;
}
