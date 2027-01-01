import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { FilePlus2, RefreshCw, PackageCheck, ReceiptText, Scale, Plus, X } from 'lucide-react';
import { ApiError } from '../api/client';
import { branchesApi, inventoryApi, productsApi, procurementApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatDate, formatNumber, StatusBadge } from '../components/StatusBadge';
import { billCheck } from '../utils/billCheck';
import { useAuth } from '../context/AuthContext';
import type { Branch, Product, PurchaseOrder, PurchaseOrderMatch, Supplier, SupplierBill, Warehouse } from '../types/api';

type Tab = 'orders' | 'receipts' | 'bills' | 'matching';
type DraftLine = { productId: string; variantId: string; productName: string; sku: string; quantity: string; unitPrice: string };

/** With `invoicesOnly` this is the Finance screen "Supplier invoices": the same bills, without the buying screens. */
export function PurchaseOrdersPage({ invoicesOnly = false }: { invoicesOnly?: boolean }) {
  const { activeBranchId, user } = useAuth();
  const [tab, setTab] = useState<Tab>(invoicesOnly ? 'bills' : 'orders');
  const [paymentDate, setPaymentDate] = useState('');
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [bills, setBills] = useState<SupplierBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [receiveOrder, setReceiveOrder] = useState<PurchaseOrder | null>(null);
  const [match, setMatch] = useState<PurchaseOrderMatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [branchId, setBranchId] = useState(activeBranchId);
  const [currencyCode, setCurrencyCode] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ productId: '', variantId: '', productName: '', sku: '', quantity: '1', unitPrice: '0' }]);
  const [receiveWarehouse, setReceiveWarehouse] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [receiveLines, setReceiveLines] = useState<Record<string, { quantity: string; expiryAt: string; supplierLot: string }>>({});
  const [billSupplier, setBillSupplier] = useState('');
  const [billPo, setBillPo] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [supplierReference, setSupplierReference] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState('');
  const [billCurrency, setBillCurrency] = useState('');
  const [subtotal, setSubtotal] = useState('');
  const [taxAmount, setTaxAmount] = useState('0');
  const [paymentBill, setPaymentBill] = useState<SupplierBill | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentReference, setPaymentReference] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [poRows, supplierRows, branchRows, warehouseRows, productRows, billRows] = await Promise.all([
        procurementApi.listPurchaseOrders(), procurementApi.listSuppliers(false), branchesApi.list(),
        invoicesOnly ? Promise.resolve([]) : inventoryApi.listWarehouses(false), invoicesOnly ? Promise.resolve([]) : productsApi.list(false), procurementApi.listSupplierBills(),
      ]);
      setOrders(poRows); setSuppliers(supplierRows); setBranches(branchRows); setWarehouses(warehouseRows); setProducts(productRows); setBills(billRows);
      if (!supplierId && supplierRows[0]) setSupplierId(supplierRows[0].id);
      const currentBranch = branchRows.find((b) => b.id === activeBranchId) || branchRows[0];
      if (currentBranch) { setBranchId((old) => old || currentBranch.id); setCurrencyCode((old) => old || currentBranch.operatingCurrencyCode); setBillCurrency((old) => old || currentBranch.operatingCurrencyCode); }
      if (!billSupplier && supplierRows[0]) setBillSupplier(supplierRows[0].id);
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load procurement data.'); }
    finally { setLoading(false); }
  }, [activeBranchId, billSupplier, supplierId, invoicesOnly]);
  useEffect(() => { void load(); }, [load]);

  const total = useMemo(() => lines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unitPrice || 0), 0), [lines]);
  const outstandingOrders = orders.filter((po) => po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED');

  function changeLine(index: number, patch: Partial<DraftLine>) { setLines((old) => old.map((line, i) => i === index ? { ...line, ...patch } : line)); }
  function chooseProduct(index: number, id: string) {
    const p = products.find((x) => x.id === id);
    changeLine(index, { productId: id, variantId: '', productName: p?.name || '', sku: p?.sku || '', unitPrice: String(p?.costPrice ?? 0) });
  }
  async function createOrder(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await procurementApi.createPurchaseOrder({ branchId, supplierId, currencyCode, expectedDate: expectedDate || undefined, notes: poNotes || undefined, items: lines.map((l) => ({ productId: l.productId || undefined, variantId: l.variantId || undefined, productName: l.productName.trim(), sku: l.sku || undefined, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice) })) });
      setCreateOpen(false); setLines([{ productId: '', variantId: '', productName: '', sku: '', quantity: '1', unitPrice: '0' }]); setPoNotes(''); setNotice('Purchase order created as a draft. A different authorized user must approve it.'); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not create purchase order.'); }
    finally { setBusy(false); }
  }
  async function runOrderAction(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError('');
    try { await action(); setNotice(success); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'The procurement action failed.'); }
    finally { setBusy(false); }
  }
  function startReceive(po: PurchaseOrder) {
    setReceiveOrder(po); setReceiveWarehouse(warehouses.find((w) => w.branchId === po.branchId)?.id || ''); setDeliveryNote('');
    const initial: Record<string, { quantity: string; expiryAt: string; supplierLot: string }> = {};
    (po.items || []).forEach((item) => { const remaining = Math.max(0, Number(item.quantity) - Number(item.receivedQuantity || 0)); if (remaining > 0 && item.productId) initial[item.id] = { quantity: String(remaining), expiryAt: '', supplierLot: '' }; });
    setReceiveLines(initial);
  }
  async function receiveGoods(e: FormEvent) {
    e.preventDefault(); if (!receiveOrder) return; setBusy(true); setError('');
    try {
      const selected = Object.entries(receiveLines).filter(([, value]) => Number(value.quantity) > 0).map(([itemId, value]) => ({ itemId, quantity: Number(value.quantity), expiryAt: value.expiryAt || undefined, supplierLot: value.supplierLot || undefined }));
      if (!selected.length) throw new Error('Enter at least one quantity to receive.');
      const posted = await procurementApi.receivePurchaseOrder(receiveOrder.id, { warehouseId: receiveWarehouse, deliveryNote: deliveryNote || undefined, lines: selected });
      const warnings = posted.receiptWarnings || [];
      setReceiveOrder(null);
      setNotice(warnings.length ? `Goods receipt posted. ${warnings.map((w) => w.message).join(' ')}` : 'Goods receipt posted. Stock ledger and lot records were updated by the backend.'); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not post goods receipt.'); }
    finally { setBusy(false); }
  }
  async function openMatch(po: PurchaseOrder) {
    setError(''); setMatch(null);
    try { setMatch(await procurementApi.matchPurchaseOrder(po.id)); setTab('matching'); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load three-way match.'); }
  }
  async function createBill(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await procurementApi.createSupplierBill({ supplierId: billSupplier, purchaseOrderId: billPo || undefined, invoiceNumber: invoiceNumber.trim(), supplierReference: supplierReference || undefined, invoiceDate, dueDate: dueDate || undefined, currencyCode: billCurrency || undefined, subtotal: Number(subtotal), taxAmount: Number(taxAmount || 0) });
      setBillOpen(false); setInvoiceNumber(''); setSupplierReference(''); setSubtotal(''); setTaxAmount('0'); setBillPo(''); setNotice('Supplier bill recorded as a draft. Approval requires a different user.'); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not create supplier bill.'); }
    finally { setBusy(false); }
  }
  async function approveBill(bill: SupplierBill) {
    setError('');
    let warning = '';
    const order = orders.find((o) => o.id === bill.purchaseOrderId);
    if (order) {
      try { warning = billCheck(bills, order, (await procurementApi.matchPurchaseOrder(order.id)).receivedValue) ?? ''; }
      catch { warning = 'The order could not be checked against its deliveries.'; }
    }
    const question = warning ? `${warning}\n\nApprove it anyway?` : 'Approve this supplier bill?';
    if (window.confirm(question)) await runOrderAction(() => procurementApi.approveSupplierBill(bill.id), 'Supplier bill approved.');
  }
  async function payBill(e: FormEvent) {
    e.preventDefault(); if (!paymentBill) return; setBusy(true); setError('');
    try { await procurementApi.paySupplierBill(paymentBill.id, { amount: Number(paymentAmount), paymentReference: paymentReference.trim(), paymentDate: paymentDate || undefined }); setPaymentBill(null); setPaymentDate(''); setPaymentAmount(''); setPaymentReference(''); setNotice('Supplier payment recorded.'); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not record supplier payment.'); }
    finally { setBusy(false); }
  }

  return <div>
    {invoicesOnly ? <div className="page-header"><div><h1 className="page-title">Supplier invoices</h1><p className="page-subtitle">Enter, approve, pay and void bills from suppliers.</p></div><div className="toolbar"><button className="btn" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div></div> : <div className="page-header"><div><h1 className="page-title">Procurement & Purchasing</h1><p className="page-subtitle">Supplier orders, goods receipts, supplier bills and three-way matching.</p></div><div className="toolbar"><button className="btn" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button><button className="btn btn-primary" type="button" onClick={() => setCreateOpen(true)}><FilePlus2 size={15}/> New purchase order</button></div></div>}
    {error && <div className="alert alert-danger">{error}</div>}{notice && <div className="alert alert-ok">{notice}<button className="btn btn-sm" type="button" onClick={() => setNotice('')}>Dismiss</button></div>}
    {!invoicesOnly && <div className="toolbar" style={{ marginBottom: 16 }}>
      {([['orders','Purchase orders'],['receipts','Awaiting receipt'],['bills','Supplier bills'],['matching','Three-way match']] as const).map(([key,label]) => <button key={key} className={`btn ${tab === key ? 'btn-primary' : ''}`} type="button" onClick={() => { setTab(key); if (key !== 'matching') setMatch(null); }}>{label}</button>)}
    </div>}
    {tab === 'orders' && <div className="card"><div className="card-header"><h2 className="card-title">Purchase orders ({orders.length})</h2></div><div className="table-wrap"><table className="data-table"><thead><tr><th>Order #</th><th>Supplier</th><th>Status</th><th>Order date</th><th>Expected</th><th className="text-right">Lines</th><th className="text-right">Total</th><th>Actions</th></tr></thead><tbody>{orders.map((po) => <tr key={po.id}><td className="mono">{po.orderNumber}</td><td>{po.supplier?.name || suppliers.find((s) => s.id === po.supplierId)?.name || po.supplierId}</td><td><StatusBadge status={po.status}/></td><td>{formatDate(po.orderDate || po.createdAt)}</td><td>{formatDate(po.expectedDate)}</td><td className="text-right">{po.items?.length || 0}</td><td className="text-right">{po.currencyCode} {formatNumber((po.items || []).reduce((n, i) => n + Number(i.quantity) * Number(i.unitPrice), 0))}</td><td><div className="toolbar">{po.status === 'DRAFT' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => { if (window.confirm('Submit this purchase order for approval?')) void runOrderAction(() => procurementApi.approvePurchaseOrder(po.id), 'Purchase order approved.'); }}>Approve</button>}{(po.status === 'APPROVED' || po.status === 'PARTIALLY_RECEIVED') && <button className="btn btn-sm" type="button" onClick={() => startReceive(po)}><PackageCheck size={14}/> Receive</button>}<button className="btn btn-sm" type="button" onClick={() => void openMatch(po)}><Scale size={14}/> Match</button>{po.status === 'PARTIALLY_RECEIVED' && <button className="btn btn-sm" type="button" onClick={() => { const reason = window.prompt('Reason for closing the outstanding quantity:'); if (reason?.trim()) void runOrderAction(() => procurementApi.closePurchaseOrder(po.id, reason), 'Purchase order closed short.'); }}>Close short</button>}{(po.status === 'DRAFT' || po.status === 'APPROVED') && <button className="btn btn-sm" type="button" onClick={() => { const reason = window.prompt('Reason for cancelling this order:'); if (reason?.trim()) void runOrderAction(() => procurementApi.cancelPurchaseOrder(po.id, reason), 'Purchase order cancelled.'); }}>Cancel</button>}</div></td></tr>)}</tbody></table>{!orders.length && <div className="empty-state">{loading ? 'Loading purchase orders...' : 'No purchase orders found.'}</div>}</div></div>}
    {tab === 'receipts' && <div className="card"><div className="card-header"><h2 className="card-title">Orders awaiting delivery ({outstandingOrders.length})</h2></div><div className="table-wrap"><table className="data-table"><thead><tr><th>Order #</th><th>Supplier</th><th>Status</th><th>Outstanding lines</th><th>Expected date</th><th/></tr></thead><tbody>{outstandingOrders.map((po) => <tr key={po.id}><td className="mono">{po.orderNumber}</td><td>{po.supplier?.name || po.supplierId}</td><td><StatusBadge status={po.status}/></td><td>{(po.items || []).filter((i) => Number(i.quantity) > Number(i.receivedQuantity || 0)).length}</td><td>{formatDate(po.expectedDate)}</td><td><button className="btn btn-sm btn-primary" type="button" onClick={() => startReceive(po)}>Record delivery</button></td></tr>)}</tbody></table>{!outstandingOrders.length && <div className="empty-state">No approved orders are awaiting delivery.</div>}</div></div>}
    {tab === 'bills' && <div className="card"><div className="card-header"><h2 className="card-title">Supplier bills ({bills.length})</h2><button className="btn btn-primary" type="button" onClick={() => setBillOpen(true)}><ReceiptText size={15}/> Enter supplier bill</button></div><div className="table-wrap"><table className="data-table"><thead><tr><th>Invoice #</th><th>Supplier</th><th>Invoice date</th><th>Due date</th><th>Status</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Actions</th></tr></thead><tbody>{bills.map((bill) => <tr key={bill.id}><td className="mono">{bill.invoiceNumber}</td><td>{bill.supplier?.name || suppliers.find((s) => s.id === bill.supplierId)?.name || bill.supplierId}</td><td>{formatDate(bill.invoiceDate)}</td><td>{formatDate(bill.dueDate)}</td><td><StatusBadge status={bill.status}/></td><td className="text-right">{bill.currencyCode} {formatNumber(bill.total)}</td><td className="text-right">{formatNumber(bill.amountPaid)}</td><td><div className="toolbar">{bill.status === 'DRAFT' && (bill.createdBy === user?.id ? <span className="muted">Someone else must approve</span> : <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void approveBill(bill)}>Approve</button>)}{(bill.status === 'APPROVED' || bill.status === 'PARTIALLY_PAID') && <button className="btn btn-sm" type="button" onClick={() => { setPaymentBill(bill); setPaymentAmount(String(Number((Number(bill.total) - Number(bill.amountPaid)).toFixed(6)))); }}>Pay</button>}{(bill.status === 'DRAFT' || bill.status === 'APPROVED') && <button className="btn btn-sm" type="button" onClick={() => { const reason = window.prompt('Reason for voiding this bill:'); if (reason?.trim()) void runOrderAction(() => procurementApi.voidSupplierBill(bill.id, reason), 'Supplier bill voided.'); }}>Void</button>}</div></td></tr>)}</tbody></table>{!bills.length && <div className="empty-state">No supplier bills have been entered.</div>}</div></div>}
    {tab === 'matching' && <div className="card"><div className="card-header"><h2 className="card-title">Purchase order / receipt / invoice matching</h2><select className="input" style={{ maxWidth: 300 }} value={match?.purchaseOrderId || ''} onChange={(e) => { const po = orders.find((o) => o.id === e.target.value); if (po) void openMatch(po); }}><option value="">Select purchase order</option>{orders.map((po) => <option key={po.id} value={po.id}>{po.orderNumber} — {po.supplier?.name || po.supplierId}</option>)}</select></div>{match ? <div className="form-grid" style={{ padding: 16 }}>{match.otherCurrencyBills?.length ? <div className="alert alert-info" style={{ gridColumn: '1 / -1' }}>Some linked invoices use a different currency and are excluded from this currency's billed total: {match.otherCurrencyBills.map((b) => `${b.invoiceNumber} (${b.currencyCode})`).join(', ')}.</div> : null}<div><span className="muted">Ordered</span><h2>{match.currencyCode} {formatNumber(match.orderedTotal)}</h2></div><div><span className="muted">Received value</span><h2>{match.currencyCode} {formatNumber(match.receivedValue)}</h2></div><div><span className="muted">Billed</span><h2>{match.currencyCode} {formatNumber(match.billedTotal)}</h2></div><div><span className="muted">Over-billed</span><h2>{match.overBilled ? 'Yes — investigate' : 'No'}</h2></div><div className="field"><label>Received but not billed</label><strong>{formatNumber(match.receivedNotYetBilled)}</strong></div><div className="field"><label>Billed but not received</label><strong>{formatNumber(match.billedNotYetReceived)}</strong></div><div className="table-wrap" style={{ gridColumn: '1 / -1' }}><table className="data-table"><thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Outstanding</th><th>Received value</th></tr></thead><tbody>{match.lines.map((line) => <tr key={line.itemId}><td>{line.productName}</td><td>{formatNumber(line.ordered)}</td><td>{formatNumber(line.received)}</td><td>{formatNumber(line.outstanding)}</td><td>{formatNumber(line.receivedValue)}</td></tr>)}</tbody></table></div><div className="table-wrap" style={{ gridColumn: '1 / -1' }}><h3>Linked supplier invoices</h3><table className="data-table"><thead><tr><th>Invoice</th><th>Currency</th><th>Total</th><th>Status</th></tr></thead><tbody>{match.bills.map((b) => <tr key={b.id}><td>{b.invoiceNumber}</td><td>{b.currencyCode}</td><td>{formatNumber(b.total)}</td><td><StatusBadge status={b.status}/></td></tr>)}</tbody></table></div></div> : <div className="empty-state">Choose an order to compare ordered, received and invoiced values.</div>}</div>}

    {createOpen && <Modal title="Create purchase order" onClose={() => setCreateOpen(false)}><form className="auth-form" onSubmit={createOrder}><div className="form-grid"><div className="field"><label>Supplier</label><select className="input" required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">Select supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div><div className="field"><label>Branch</label><select className="input" required value={branchId} onChange={(e) => { setBranchId(e.target.value); const b = branches.find((x) => x.id === e.target.value); if (b) setCurrencyCode(b.operatingCurrencyCode); }}><option value="">Select branch</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div><div className="field"><label>Currency</label><input className="input" required maxLength={3} value={currencyCode} onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())}/></div><div className="field"><label>Expected delivery</label><input className="input" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)}/></div></div><h3>Order lines</h3>{lines.map((line,index) => <div className="form-grid" key={index} style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}><div className="field"><label>Catalog item</label><select className="input" required value={line.productId} onChange={(e) => chooseProduct(index,e.target.value)}><option value="">Select item</option>{products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}</select></div><div className="field"><label>Item description</label><input className="input" required value={line.productName} onChange={(e) => changeLine(index,{productName:e.target.value})}/></div><div className="field"><label>Variant / size</label><select className="input" value={line.variantId} onChange={(e) => changeLine(index,{variantId:e.target.value})} disabled={!line.productId}><option value="">Default / no variant</option>{(products.find((p) => p.id === line.productId)?.variants || []).filter((v) => v.isActive !== false).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div><div className="field"><label>SKU (optional)</label><input className="input" value={line.sku} onChange={(e) => changeLine(index,{sku:e.target.value})}/></div><div className="field"><label>Quantity</label><input className="input" type="number" min="0.000001" step="any" required value={line.quantity} onChange={(e) => changeLine(index,{quantity:e.target.value})}/></div><div className="field"><label>Unit price</label><input className="input" type="number" min="0" step="any" required value={line.unitPrice} onChange={(e) => changeLine(index,{unitPrice:e.target.value})}/></div><button type="button" className="btn btn-sm" disabled={lines.length === 1} onClick={() => setLines((old) => old.filter((_,i) => i !== index))}><X size={14}/> Remove line</button></div>)}<button className="btn" type="button" onClick={() => setLines((old) => [...old,{productId:'',variantId:'',productName:'',sku:'',quantity:'1',unitPrice:'0'}])}><Plus size={14}/> Add line</button><div className="field"><label>Notes</label><textarea className="input" rows={2} value={poNotes} onChange={(e) => setPoNotes(e.target.value)}/></div><p><strong>Estimated total: {currencyCode} {formatNumber(total)}</strong></p><div className="modal-footer"><button className="btn" type="button" onClick={() => setCreateOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={busy || !branchId || !supplierId}>{busy ? 'Saving...' : 'Create draft order'}</button></div></form></Modal>}
    {receiveOrder && <Modal title={`Receive goods — ${receiveOrder.orderNumber}`} onClose={() => setReceiveOrder(null)}><form className="auth-form" onSubmit={receiveGoods}><div className="field"><label>Receiving warehouse</label><select className="input" required value={receiveWarehouse} onChange={(e) => setReceiveWarehouse(e.target.value)}><option value="">Select warehouse</option>{warehouses.filter((w) => w.branchId === receiveOrder.branchId).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}</select></div><div className="field"><label>Supplier delivery note / waybill</label><input className="input" value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)}/></div>{(receiveOrder.items || []).filter((i) => receiveLines[i.id]).map((item) => <div key={item.id} className="form-grid"><div className="field"><label>{item.productName} — outstanding {formatNumber(Number(item.quantity)-Number(item.receivedQuantity||0))}</label><input className="input" type="number" min="0" max={Number(item.quantity)-Number(item.receivedQuantity||0)} step="any" value={receiveLines[item.id]?.quantity || ''} onChange={(e) => setReceiveLines((old) => ({...old,[item.id]:{...old[item.id],quantity:e.target.value}}))}/></div><div className="field"><label>Supplier lot {(products.find((p) => p.id === item.productId)?.tracksLots) ? '(required)' : '(optional)'}</label><input className="input" required={!!products.find((p) => p.id === item.productId)?.tracksLots} value={receiveLines[item.id]?.supplierLot || ''} onChange={(e) => setReceiveLines((old) => ({...old,[item.id]:{...old[item.id],supplierLot:e.target.value}}))}/></div><div className="field"><label>Expiry date {(products.find((p) => p.id === item.productId)?.tracksLots) ? '(required)' : '(optional)'}</label><input className="input" type="date" required={!!products.find((p) => p.id === item.productId)?.tracksLots} value={receiveLines[item.id]?.expiryAt || ''} onChange={(e) => setReceiveLines((old) => ({...old,[item.id]:{...old[item.id],expiryAt:e.target.value}}))}/></div></div>)}<p className="muted">Only the entered quantities will be received. The backend creates the goods receipt and stock ledger movements, and updates lot records for tracked items.</p><div className="modal-footer"><button className="btn" type="button" onClick={() => setReceiveOrder(null)}>Cancel</button><button className="btn btn-primary" disabled={busy || !receiveWarehouse}>{busy ? 'Posting...' : 'Post goods receipt'}</button></div></form></Modal>}
    {billOpen && <Modal title="Enter supplier invoice" onClose={() => setBillOpen(false)}><form className="auth-form" onSubmit={createBill}><div className="form-grid"><div className="field"><label>Supplier</label><select className="input" required value={billSupplier} onChange={(e) => setBillSupplier(e.target.value)}><option value="">Select supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div><div className="field"><label>Purchase order (optional)</label><select className="input" value={billPo} onChange={(e) => { setBillPo(e.target.value); const po = orders.find((x) => x.id === e.target.value); if (po) { setBillSupplier(po.supplierId); setBillCurrency(po.currencyCode); } }}><option value="">Not linked to an order</option>{orders.filter((po) => po.supplierId === billSupplier && po.status !== 'DRAFT' && po.status !== 'CANCELLED').map((po) => <option key={po.id} value={po.id}>{po.orderNumber}</option>)}</select></div><div className="field"><label>Supplier invoice number</label><input className="input" required value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)}/></div><div className="field"><label>Supplier reference</label><input className="input" value={supplierReference} onChange={(e) => setSupplierReference(e.target.value)}/></div><div className="field"><label>Invoice date</label><input className="input" type="date" required value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)}/></div><div className="field"><label>Due date</label><input className="input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)}/></div><div className="field"><label>Currency (3 letters)</label><input className="input" required minLength={3} maxLength={3} value={billCurrency} onChange={(e) => setBillCurrency(e.target.value.toUpperCase())}/></div><div className="field"><label>Subtotal before tax</label><input className="input" type="number" min="0.000001" step="any" required value={subtotal} onChange={(e) => setSubtotal(e.target.value)}/></div><div className="field"><label>Tax amount</label><input className="input" type="number" min="0" step="any" value={taxAmount} onChange={(e) => setTaxAmount(e.target.value)}/></div></div><p className="muted">The backend calculates total and base-currency value using the effective exchange rate on the invoice date. A missing rate must be configured before posting.</p><div className="modal-footer"><button className="btn" type="button" onClick={() => setBillOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={busy || !billSupplier}>{busy ? 'Saving...' : 'Save draft bill'}</button></div></form></Modal>}
    {paymentBill && <Modal title={`Pay supplier bill — ${paymentBill.invoiceNumber}`} onClose={() => setPaymentBill(null)}><form className="auth-form" onSubmit={payBill}><p>Outstanding: <strong>{paymentBill.currencyCode} {formatNumber(Number(paymentBill.total)-Number(paymentBill.amountPaid))}</strong></p><div className="field"><label>Payment amount</label><input className="input" type="number" min="0.000001" max={Number(paymentBill.total)-Number(paymentBill.amountPaid)} step="any" required value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)}/></div><div className="field"><label>Payment date (today if left empty)</label><input className="input" type="date" max={new Date().toISOString().slice(0, 10)} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)}/></div><div className="field"><label>Bank payment reference (unique)</label><input className="input" minLength={3} required value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)}/></div><div className="modal-footer"><button className="btn" type="button" onClick={() => setPaymentBill(null)}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? 'Recording...' : 'Record payment'}</button></div></form></Modal>}
  </div>;
}
