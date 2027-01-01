import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api/client';
import { accountingApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { useAuth } from '../context/AuthContext';

type Bank = { id: string; name: string; bankName: string; currencyCode: string };
type Line = { id: string; transactionDate: string; description: string; amount: string; status: string };
type Journal = { id: string; journalNumber: string; description?: string | null; transactionDate: string };
type Ledger = { id: string; code?: string; name: string; type: string; isActive?: boolean };
type Preview = { bookBalance: string; expectedStatement: string; statementBalance: string; difference: string; balanced: boolean; unmatchedStatementLines: unknown[]; outstandingInBooks: Array<{ journalNumber?: string; description?: string; date: string; amount: string }> };

const call = <T,>(path: string, body?: unknown) => apiRequest<T>(path, body === undefined ? {} : { method: 'POST', body });
const num = (v: string | number) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** One row per line: YYYY-MM-DD,description,amount (money out is negative, no thousands separators). */
function parseStatement(text: string) {
  return text.split(/\r?\n/).map((r) => r.trim()).filter((r) => r && !/^date\s*,/i.test(r)).map((row, i) => {
    const m = /^(\d{4}-\d{2}-\d{2}),(.*),\s*(-?\d+(?:\.\d{1,6})?)$/.exec(row);
    const description = m?.[2].trim().replace(/^"|"$/g, '').replace(/""/g, '"');
    if (!m || !description) throw new Error(`Row ${i + 1} is not "YYYY-MM-DD,description,amount": ${row}`);
    return { date: m[1], description: description.slice(0, 200), amount: Number(m[3]) };
  });
}

export function BankingPage() {
  const { activeBranchId } = useAuth();
  const [banks, setBanks] = useState<Bank[]>([]);
  const [ledger, setLedger] = useState<Ledger[]>([]);
  const [bankId, setBankId] = useState('');
  const [status, setStatus] = useState('UNMATCHED');
  const [lines, setLines] = useState<Line[]>([]);
  const [adding, setAdding] = useState<{ name: string; bankName: string; accountNumberLast4: string; accountId: string } | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [work, setWork] = useState<{ line: Line; suggestions: Journal[]; accountId: string } | null>(null);
  const [date, setDate] = useState('');
  const [balance, setBalance] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [b, a] = await Promise.all([call<Bank[]>('/banking/accounts'), accountingApi.accounts()]);
      setBanks(b); setLedger(a as Ledger[]); setBankId((old) => old || b[0]?.id || '');
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not load banking.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const loadLines = useCallback(async () => {
    setLines([]);
    if (!bankId) return;
    try { setLines(await call<Line[]>(`/banking/accounts/${bankId}/lines?limit=500&status=${status}`)); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not load statement lines.'); }
  }, [bankId, status]);
  useEffect(() => { void loadLines(); }, [loadLines]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.'); }
    finally { setBusy(false); }
  }
  const changed = async (message: string) => { setNotice(message); setWork(null); setPreview(null); await loadLines(); };
  const act = (line: Line, verb: 'unmatch' | 'ignore') => run(async () => { await call(`/banking/lines/${line.id}/${verb}`, {}); await changed('Updated.'); });
  const openLine = (line: Line) => run(async () => setWork({ line, accountId: '', suggestions: await call<Journal[]>(`/banking/lines/${line.id}/suggestions`) }));

  function addBank(e: FormEvent) {
    e.preventDefault(); if (!adding) return;
    void run(async () => {
      await call('/banking/accounts', { name: adding.name.trim(), bankName: adding.bankName.trim(), accountNumberLast4: adding.accountNumberLast4 || undefined, accountId: adding.accountId || undefined, branchId: activeBranchId });
      setAdding(null); await load();
    });
  }
  function importCsv() {
    void run(async () => {
      const rows = parseStatement(csv || '');
      if (!rows.length) throw new Error('Paste at least one row.');
      if (rows.length > 500) throw new Error('Import at most 500 rows at a time.');
      const r = await call<{ imported: number; duplicates: number }>(`/banking/accounts/${bankId}/statement`, { lines: rows });
      setCsv(null); await changed(`${r.imported} imported, ${r.duplicates} already there.`);
    });
  }
  const query = () => ({ statementDate: date, statementBalance: Number(balance) });
  const check = () => run(async () => setPreview(await call<Preview>(`/banking/accounts/${bankId}/reconciliation?statementDate=${date}&statementBalance=${encodeURIComponent(balance)}`)));
  const record = () => { if (window.confirm(`Record the reconciliation to ${date}?`)) void run(async () => { await call(`/banking/accounts/${bankId}/reconcile`, query()); await changed('Reconciliation recorded.'); }); };

  return <div>
    <div className="page-header"><div><h1 className="page-title">Bank Reconciliation</h1><p className="page-subtitle">Import a statement, match each line to the books, then agree the balance.</p></div><button className="btn" disabled={!activeBranchId} onClick={() => setAdding({ name: '', bankName: '', accountNumberLast4: '', accountId: '' })}>New bank account</button></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}
    {notice ? <div className="alert alert-ok">{notice}</div> : null}
    <div className="toolbar mb-16">
      <select className="select" value={bankId} onChange={(e) => { setBankId(e.target.value); setPreview(null); }}>{banks.length ? null : <option value="">No bank accounts yet</option>}{banks.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.bankName} ({b.currencyCode})</option>)}</select>
      <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>{['UNMATCHED', 'MATCHED', 'RECONCILED', 'IGNORED'].map((s) => <option key={s}>{s}</option>)}</select>
      <button className="btn btn-primary" disabled={!bankId} onClick={() => setCsv('')}>Import statement</button>
    </div>
    <div className="card mb-16"><div className="card-header">Statement lines (up to 500)</div><div className="table-wrap"><table className="data-table"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Actions</th></tr></thead><tbody>{lines.map((l) => <tr key={l.id}><td>{l.transactionDate.slice(0, 10)}</td><td>{l.description}</td><td>{num(l.amount)}</td><td>{l.status === 'UNMATCHED' ? <><button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void openLine(l)}>Match</button> <button className="btn btn-sm" disabled={busy} onClick={() => void act(l, 'ignore')}>Ignore</button></> : l.status !== 'RECONCILED' ? <button className="btn btn-sm" disabled={busy} onClick={() => void act(l, 'unmatch')}>Undo</button> : '—'}</td></tr>)}</tbody></table></div></div>
    <div className="card"><div className="card-header">Reconcile</div><div className="toolbar"><input className="input" type="date" value={date} onChange={(e) => { setDate(e.target.value); setPreview(null); }} /><input className="input" type="number" step="any" placeholder="Statement closing balance" value={balance} onChange={(e) => { setBalance(e.target.value); setPreview(null); }} /><button className="btn" disabled={busy || !bankId || !date || balance === ''} onClick={() => void check()}>Check</button></div>
      {preview ? <div><p>Books: {num(preview.bookBalance)} · Expected on statement: {num(preview.expectedStatement)} · Statement: {num(preview.statementBalance)} · <strong>Difference: {num(preview.difference)}</strong> · Unmatched lines: {preview.unmatchedStatementLines.length}</p>
        {preview.outstandingInBooks.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Not yet on statement</th><th>Date</th><th>Amount</th></tr></thead><tbody>{preview.outstandingInBooks.map((o, i) => <tr key={i}><td>{o.journalNumber} {o.description}</td><td>{o.date}</td><td>{num(o.amount)}</td></tr>)}</tbody></table></div> : null}
        <button className="btn btn-primary" disabled={busy || !preview.balanced} onClick={record}>Record reconciliation</button></div> : null}
    </div>
    {adding ? <Modal title="New bank account" onClose={() => setAdding(null)}><form className="auth-form" onSubmit={addBank}>
      <div className="field"><label>Account name</label><input className="input" required minLength={2} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></div>
      <div className="field"><label>Bank</label><input className="input" required minLength={2} value={adding.bankName} onChange={(e) => setAdding({ ...adding, bankName: e.target.value })} /></div>
      <div className="field"><label>Last 4 digits</label><input className="input" pattern="\d{4}" value={adding.accountNumberLast4} onChange={(e) => setAdding({ ...adding, accountNumberLast4: e.target.value })} /></div>
      <div className="field"><label>Ledger account</label><select className="select" value={adding.accountId} onChange={(e) => setAdding({ ...adding, accountId: e.target.value })}><option value="">Default bank account</option>{ledger.filter((a) => a.type === 'ASSET' && a.isActive !== false).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></div>
      {error ? <div className="alert alert-danger">{error}</div> : null}<button className="btn btn-primary" disabled={busy}>Create</button></form></Modal> : null}
    {csv !== null ? <Modal title="Import statement" onClose={() => setCsv(null)}><p className="muted">One row per line: 2026-12-31,Card settlement,1500.00 — money out is negative.</p><input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setCsv); }} /><textarea className="input" rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} />{error ? <div className="alert alert-danger">{error}</div> : null}<button className="btn btn-primary" disabled={busy} onClick={importCsv}>Import</button></Modal> : null}
    {work ? <Modal title={`${work.line.description} — ${num(work.line.amount)}`} onClose={() => setWork(null)}>
      {work.suggestions.length ? work.suggestions.map((j) => <p key={j.id}>{j.journalNumber} · {j.transactionDate.slice(0, 10)} · {j.description} <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(async () => { await call(`/banking/lines/${work.line.id}/match`, { journalEntryId: j.id }); await changed('Matched.'); })}>Use</button></p>) : <p className="muted">No journal has this amount near this date.</p>}
      <div className="field"><label>Or book it now against</label><select className="select" value={work.accountId} onChange={(e) => setWork({ ...work, accountId: e.target.value })}><option value="">Choose an account</option>{ledger.filter((a) => a.isActive !== false).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <button className="btn" disabled={busy || !work.accountId} onClick={() => { if (window.confirm('Post a new journal for this line?')) void run(async () => { await call(`/banking/lines/${work.line.id}/book`, { accountId: work.accountId }); await changed('Booked and matched.'); }); }}>Book to ledger</button>
    </Modal> : null}
  </div>;
}
