import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest, unwrapList } from '../api/client';
import { allSaleCustomers, productsApi, type CustomerRecord } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import type { Product } from '../types/api';

type Item = { id?: string; productName: string; quantity: string; unitPrice: string; lineTotal?: string };
type Invoice = { id: string; invoiceNumber: string; status: string; issueDate: string; dueDate?: string | null; currencyCode: string; total: string; notes?: string | null; customer: { name: string }; branch: { name: string }; items: Item[] };
type Line = { productId: string; productName: string; quantity: string; unitPrice: string };

const blank = (): Line => ({ productId: '', productName: '', quantity: '1', unitPrice: '' });
const num = (v: string | number) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString() : '—');

export function InvoicesPage() {
  const { activeBranchId, branches, user } = useAuth();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Invoice | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [currency, setCurrency] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rates, setRates] = useState<Array<{ id: string; name: string; rate: string; isActive: boolean; countryCode: string }>>([]);
  const [taxId, setTaxId] = useState('');

  const load = useCallback(async () => {
    // Each list loads on its own, so a customer or product failure does not blank the invoices.
    const failed: string[] = [];
    const part = async (name: string, run: () => Promise<void>) => {
      try { await run(); } catch (e) { failed.push(e instanceof ApiError ? `${name}: ${e.message}` : `Could not load ${name}.`); }
    };
    await Promise.all([
      part('invoices', async () => setInvoices(unwrapList<Invoice>(await apiRequest<unknown>('/invoices')))),
      part('customers', async () => setCustomers(await allSaleCustomers())),
      part('products', async () => setProducts((await productsApi.list(false)).filter((x) => x.kind === 'PRODUCT'))),
      part('tax rates', async () => setRates(unwrapList<(typeof rates)[number]>(await apiRequest<unknown>('/tax-rates')).filter((r) => r.isActive))),
    ]);
    setError(failed.join(' '));
  }, []);
  useEffect(() => { void load(); }, [load]);

  const change = (i: number, patch: Partial<Line>) => setLines((old) => old.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitPrice || 0), 0);
  function start() {
    setError(''); setCustomerId(''); setDueDate(''); setNotes(''); setLines([blank()]);
    setCurrency(branches.find((b) => b.id === activeBranchId)?.operatingCurrencyCode || user?.baseCurrencyCode || '');
    setOpen(true);
  }
  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await apiRequest('/invoices', { method: 'POST', body: { branchId: activeBranchId, customerId, currencyCode: currency, dueDate: dueDate || undefined, notes: notes.trim() || undefined, items: lines.map((l) => ({ ...l, productId: l.productId || undefined, productName: l.productName.trim() })) } });
      setOpen(false); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not create the invoice.'); }
    finally { setBusy(false); }
  }

  async function act(path: string, body: object) {
    setBusy(true); setError('');
    try { await apiRequest(path, { method: 'POST', body }); setView(null); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'That did not work.'); }
    finally { setBusy(false); }
  }

  return <div>
    <div className="page-header"><div><h1 className="page-title">Invoices</h1><p className="page-subtitle">Issuing an invoice adds it to the customer’s balance. Post it from Accounting; take payments from Customers.</p></div><button className="btn btn-primary" onClick={start} disabled={!activeBranchId}>New draft</button></div>
    {error && !open ? <div className="alert alert-danger">{error}</div> : null}
    <div className="card"><div className="card-header">Latest 300</div><div className="table-wrap"><table className="data-table"><thead><tr><th>Number</th><th>Customer</th><th>Date</th><th>Due</th><th>Total</th><th>Status</th><th /></tr></thead><tbody>{invoices.map((i) => <tr key={i.id}><td className="mono">{i.invoiceNumber.length > 30 ? i.invoiceNumber.slice(0, 12) : i.invoiceNumber}</td><td>{i.customer.name}</td><td>{day(i.issueDate)}</td><td>{day(i.dueDate)}</td><td>{i.currencyCode} {num(i.total)}</td><td><StatusBadge status={i.status} /></td><td><button className="btn btn-sm" onClick={() => { setError(''); setTaxId(''); setView(i); }}>View</button></td></tr>)}</tbody></table></div></div>
    {open ? <Modal title="New draft invoice" onClose={() => setOpen(false)}><form className="auth-form" onSubmit={create}>
      <div className="field"><label>Customer</label><select className="select" required value={customerId} onChange={(e) => setCustomerId(e.target.value)}><option value="">Select customer</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <div className="field"><label>Currency</label><input className="input" required minLength={3} maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></div>
      <div className="field"><label>Due date</label><input className="input" type="date" min={today()} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
      {lines.map((l, i) => <div className="form-grid" key={i}>
        <div className="field"><label>Product</label><select className="select" value={l.productId} onChange={(e) => { const p = products.find((x) => x.id === e.target.value); change(i, { productId: e.target.value, productName: p?.name || '', unitPrice: String(p?.unitPrice ?? '') }); }}><option value="">Other (type below)</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <div className="field"><label>Description</label><input className="input" required maxLength={180} readOnly={!!l.productId} value={l.productName} onChange={(e) => change(i, { productName: e.target.value })} /></div>
        <div className="field"><label>Quantity</label><input className="input" type="number" step="any" min="0.000001" required value={l.quantity} onChange={(e) => change(i, { quantity: e.target.value })} /></div>
        <div className="field"><label>Unit price</label><input className="input" type="number" step="any" min="0" required value={l.unitPrice} onChange={(e) => change(i, { unitPrice: e.target.value })} /></div>
        {lines.length > 1 ? <button type="button" className="btn btn-sm" onClick={() => setLines(lines.filter((_, n) => n !== i))}>Remove</button> : null}
      </div>)}
      <button type="button" className="btn" onClick={() => setLines([...lines, blank()])}>Add line</button>
      <div className="field"><label>Notes</label><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <p><strong>Total: {currency} {num(total)}</strong></p>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <button className="btn btn-primary" disabled={busy}>Save draft</button>
    </form></Modal> : null}
    {view ? <Modal title={`${view.customer.name} — ${view.currencyCode} ${num(view.total)}`} onClose={() => setView(null)}><p className="muted">{view.invoiceNumber} · {view.branch.name}</p><div className="table-wrap"><table className="data-table"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>{view.items.map((x) => <tr key={x.id}><td>{x.productName}</td><td>{Number(x.quantity)}</td><td>{num(x.unitPrice)}</td><td>{num(x.lineTotal || 0)}</td></tr>)}</tbody></table></div>{view.notes ? <p>{view.notes}</p> : null}
      {error ? <div className="alert alert-danger">{error}</div> : null}
      {view.status === 'DRAFT' ? <><div className="field"><label>Tax</label><select className="select" value={taxId} onChange={(e) => setTaxId(e.target.value)}><option value="">No tax</option>{rates.filter((r) => r.countryCode === branches.find((b) => b.name === view.branch.name)?.countryCode).map((r) => <option key={r.id} value={r.id}>{r.name} ({Number(r.rate)}%)</option>)}</select></div><button className="btn btn-primary" disabled={busy} onClick={() => act(`/invoices/${view.id}/issue`, { taxConfigurationId: taxId || undefined })}>Issue invoice</button></> : null}
      {view.status !== 'VOID' && ['OWNER', 'ADMIN', 'ACCOUNTANT'].includes(user?.role || '') ? <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void act(`/invoices/${view.id}/void`, { reason: new FormData(e.currentTarget).get('reason') }); }}><input className="input" name="reason" required maxLength={300} placeholder="Reason for voiding" /><button className="btn" disabled={busy}>Void</button></form> : null}
    </Modal> : null}
  </div>;
}
