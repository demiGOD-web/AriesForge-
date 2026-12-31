import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest, unwrapList } from '../api/client';
import { Modal } from '../components/Modal';
import { useAuth } from '../context/AuthContext';

type Customer = { id: string; name: string; phone?: string | null; email?: string | null; address?: string | null };
type Account = { customerId: string; name: string; creditLimit: string | null; balance: string; overLimit: boolean };
type Ageing = { customers: Array<{ customerId: string; name: string; owed: string; current: string; days31to60: string; days61to90: string; over90: string }> };
type Payment = { id: string; no: string; customerId: string; method: string; amount: string; receivedAt: string; voidedAt?: string | null };
type Statement = { name: string; closing: string; entries: Array<{ id: string; date: string; kind: string; ref: string; debit: string; credit: string; balance: string }> };

const post = <T,>(path: string, body: unknown, method: 'POST' | 'PATCH' | 'PUT' = 'POST') => apiRequest<T>(path, { method, body });
const num = (v: string | number | null | undefined) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (v: string) => new Date(v).toLocaleDateString();

async function allCustomers() {
  const out: Customer[] = [];
  for (let skip = 0; ; skip += 200) {
    const page = unwrapList<Customer>(await apiRequest<unknown>(`/customers?skip=${skip}`));
    out.push(...page);
    if (page.length < 200) return out;
  }
}

export function CustomersPage() {
  const { user, activeBranchId } = useAuth();
  const books = ['OWNER', 'ADMIN', 'ACCOUNTANT'].includes(user?.role || '');
  const [tab, setTab] = useState<'customers' | 'ageing' | 'payments'>('customers');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [ageing, setAgeing] = useState<Ageing['customers']>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<Partial<Customer> | null>(null);
  const [pay, setPay] = useState<{ customerId: string; amount: string; method: string; reference: string; clientRef: string } | null>(null);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [c, a, g, p] = await Promise.all([allCustomers(), apiRequest<Account[]>('/receivables/customers'), apiRequest<Ageing>('/receivables/ageing'), apiRequest<Payment[]>('/receivables/payments?take=500')]);
      setCustomers(c); setAccounts(a); setAgeing(g.customers); setPayments(p);
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not load customers.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<unknown>, done?: () => void) {
    setBusy(true); setError('');
    try { await action(); done?.(); await load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'That did not work.'); }
    finally { setBusy(false); }
  }
  function save(e: FormEvent) {
    e.preventDefault(); if (!edit) return;
    const body = { name: edit.name?.trim(), phone: edit.phone?.trim() || undefined, email: edit.email?.trim() || undefined, address: edit.address?.trim() || undefined };
    void run(() => edit.id ? post(`/customers/${edit.id}`, body, 'PATCH') : post('/customers', body), () => setEdit(null));
  }
  function receive(e: FormEvent) {
    e.preventDefault(); if (!pay) return;
    void run(() => post('/receivables/payments', { ...pay, amount: Number(pay.amount), reference: pay.reference.trim() || undefined, branchId: activeBranchId || undefined }), () => setPay(null));
  }
  function setLimit(id: string, current: string | null) {
    const value = window.prompt('Credit limit (leave empty to switch credit off):', current ?? '');
    if (value === null) return;
    void run(() => post(`/receivables/customers/${id}/credit-limit`, { creditLimit: value.trim() === '' ? null : Number(value) }, 'PUT'));
  }
  function voidPayment(p: Payment) {
    const reason = window.prompt(`Reason for voiding payment ${p.no}:`);
    if (reason?.trim()) void run(() => post(`/receivables/payments/${p.id}/void`, { reason: reason.trim() }));
  }
  const openStatement = (id: string) => run(async () => setStatement(await apiRequest<Statement>(`/receivables/customers/${id}/statement`)));
  const nameOf = (id: string) => customers.find((c) => c.id === id)?.name || id;
  const account = new Map(accounts.map((a) => [a.customerId, a]));
  const shown = customers.filter((c) => `${c.name} ${c.phone || ''} ${c.email || ''}`.toLowerCase().includes(search.trim().toLowerCase()));

  return <div>
    <div className="page-header"><div><h1 className="page-title">Customers &amp; Receivables</h1><p className="page-subtitle">Accounts, credit limits and payments, in {user?.baseCurrencyCode || 'company currency'}.</p></div><button className="btn btn-primary" onClick={() => setEdit({})}>New customer</button></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}
    <div className="toolbar mb-16">{([['customers', 'Customers'], ['ageing', 'Who owes'], ['payments', 'Payments']] as const).map(([k, label]) => <button key={k} className={`btn ${tab === k ? 'btn-primary' : ''}`} onClick={() => setTab(k)}>{label}</button>)}</div>
    {tab === 'customers' ? <div className="card"><div className="card-header"><input className="input search-input" placeholder="Search customers" value={search} onChange={(e) => setSearch(e.target.value)} /></div><div className="table-wrap"><table className="data-table"><thead><tr><th>Name</th><th>Phone</th><th>Owes</th><th>Credit limit</th><th>Actions</th></tr></thead><tbody>{shown.map((c) => { const a = account.get(c.id); return <tr key={c.id}><td>{c.name}</td><td>{c.phone || '—'}</td><td>{num(a?.balance)}{a?.overLimit ? ' (over limit)' : ''}</td><td>{a?.creditLimit == null ? 'No credit' : num(a.creditLimit)}</td><td><button className="btn btn-sm" onClick={() => setEdit(c)}>Edit</button> <button className="btn btn-sm" onClick={() => void openStatement(c.id)}>Statement</button>{books ? <> <button className="btn btn-sm" onClick={() => setLimit(c.id, a?.creditLimit ?? null)}>Limit</button> {Number(a?.balance) > 0 ? <button className="btn btn-sm btn-primary" onClick={() => setPay({ customerId: c.id, amount: '', method: 'CASH', reference: '', clientRef: `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` })}>Receive</button> : null}</> : null}</td></tr>; })}</tbody></table></div></div> : null}
    {tab === 'ageing' ? <div className="card"><div className="table-wrap"><table className="data-table"><thead><tr><th>Customer</th><th>Owed</th><th>0–30</th><th>31–60</th><th>61–90</th><th>Over 90</th></tr></thead><tbody>{ageing.map((a) => <tr key={a.customerId}><td>{a.name}</td><td>{num(a.owed)}</td><td>{num(a.current)}</td><td>{num(a.days31to60)}</td><td>{num(a.days61to90)}</td><td>{num(a.over90)}</td></tr>)}</tbody></table></div></div> : null}
    {tab === 'payments' ? <div className="card"><div className="card-header">Latest 500 payments</div><div className="table-wrap"><table className="data-table"><thead><tr><th>No.</th><th>Date</th><th>Customer</th><th>Method</th><th>Amount</th><th /></tr></thead><tbody>{payments.map((p) => <tr key={p.id}><td>{p.no}</td><td>{day(p.receivedAt)}</td><td>{nameOf(p.customerId)}</td><td>{p.method}</td><td>{num(p.amount)}</td><td>{p.voidedAt ? 'Voided' : books ? <button className="btn btn-sm" disabled={busy} onClick={() => voidPayment(p)}>Void</button> : null}</td></tr>)}</tbody></table></div></div> : null}
    {edit ? <Modal title={edit.id ? 'Edit customer' : 'New customer'} onClose={() => setEdit(null)}><form className="auth-form" onSubmit={save}>{(['name', 'phone', 'email', 'address'] as const).map((k) => <div className="field" key={k}><label>{k[0].toUpperCase() + k.slice(1)}</label><input className="input" required={k === 'name'} type={k === 'email' ? 'email' : 'text'} value={edit[k] || ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></div>)}{error ? <div className="alert alert-danger">{error}</div> : null}<button className="btn btn-primary" disabled={busy}>Save</button></form></Modal> : null}
    {pay ? <Modal title={`Payment from ${nameOf(pay.customerId)}`} onClose={() => setPay(null)}><form className="auth-form" onSubmit={receive}><div className="field"><label>Amount</label><input className="input" type="number" step="any" min="0.000001" required value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div><div className="field"><label>Method</label><select className="select" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{['CASH', 'CARD', 'TRANSFER', 'MOBILE', 'OTHER'].map((m) => <option key={m}>{m}</option>)}</select></div><div className="field"><label>Reference</label><input className="input" maxLength={64} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></div>{error ? <div className="alert alert-danger">{error}</div> : null}<button className="btn btn-primary" disabled={busy}>Record payment</button></form></Modal> : null}
    {statement ? <Modal title={`${statement.name} — owes ${num(statement.closing)}`} onClose={() => setStatement(null)}><div className="table-wrap"><table className="data-table"><thead><tr><th>Date</th><th>Type</th><th>Ref</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>{statement.entries.map((x) => <tr key={x.id}><td>{day(x.date)}</td><td>{x.kind.replace(/_/g, ' ')}</td><td>{x.ref}</td><td>{num(x.debit)}</td><td>{num(x.credit)}</td><td>{num(x.balance)}</td></tr>)}</tbody></table></div></Modal> : null}
  </div>;
}
