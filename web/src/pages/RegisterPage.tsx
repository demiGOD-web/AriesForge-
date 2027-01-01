import { useCallback, useEffect, useState } from 'react';
import { apiRequest, unwrapList } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { CreateForm } from '../components/CreateForm';
import { CREATES, CREATE_ROLES, REGISTERS, type Action, type Column, type Table } from '../registers';

type Row = Record<string, unknown>;

/** Reads "supplier.name" style paths. */
function read(row: Row, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value as Row | null | undefined)?.[key], row);
}

export function cell(row: Row, column: Column): string {
  const value = read(row, column.key);
  if (value === null || value === undefined || value === '') return '—';
  if (column.type === 'date') return String(value).slice(0, 10);
  if (column.type === 'number') return Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (column.type === 'yesno') return value ? 'Yes' : 'No';
  if (column.type === 'count') return String((value as unknown[]).length);
  return String(value);
}

function RegisterTable({ table }: { table: Table }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');

  const { user } = useAuth();
  const actions = (table.actions ?? []).filter((a) => a.roles.includes(user?.role || ''));
  const [open, setOpen] = useState<{ action: Action; row: Row } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const create = CREATE_ROLES.includes(user?.role || '') ? CREATES[table.path] : undefined;

  const load = useCallback(async () => {
    setState('loading');
    try {
      const data = await apiRequest<unknown>(table.path);
      setRows(table.field ? ((data as Record<string, Row[]>)[table.field] ?? []) : unwrapList<Row>(data));
      setState('ready');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not load this list.');
      setState('failed');
    }
  }, [table]);

  useEffect(() => { void load(); }, [load]);

  function start(action: Action, row: Row) {
    setError('');
    setValues(Object.fromEntries((action.fields ?? []).map((f) => [f.key, f.from ? String(row[f.from] ?? '') : f.options?.[0] ?? ''])));
    setOpen({ action, row });
  }

  async function submit() {
    if (!open || busy) return;
    const { action, row } = open;
    const sent: Row = {};
    for (const f of action.fields ?? []) {
      const text = (values[f.key] ?? '').trim();
      if (!text && !f.optional) { setError(`${f.label} is needed.`); return; }
      if (text) sent[f.key] = f.type === 'number' ? Number(text) : text;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(action.path(row), { method: action.method, body: action.body ? action.body(row, sent) : sent });
      setOpen(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }

  const query = search.trim().toLowerCase();
  const shown = rows.filter((row) => !query || table.columns.some((c) => cell(row, c).toLowerCase().includes(query)));

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="section-title">{table.title}</h2>
        <div className="toolbar">
          <input className="input search-input" placeholder="Search..." aria-label={`Search ${table.title}`} value={search} onChange={(e) => setSearch(e.target.value)} />
          <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={state === 'loading'}>Refresh</button>
        </div>
      </div>
      {create ? <CreateForm create={create} onSaved={load} /> : null}
      {open ? (
        <div className="toolbar" role="group" aria-label={open.action.label}>
          <strong>{open.action.label}: {cell(open.row, table.columns[0])}</strong>
          {(open.action.fields ?? []).map((f) => {
            const props = { className: 'input', 'aria-label': f.label, value: values[f.key] ?? '', onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [f.key]: e.target.value })) };
            return f.options
              ? <select key={f.key} {...props}>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
              : <input key={f.key} {...props} type={f.type ?? 'text'} min={f.type ? 0 : undefined} step={f.type ? 'any' : undefined} placeholder={f.label} />;
          })}
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Saving...' : 'Confirm'}</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setOpen(null)}>Close</button>
        </div>
      ) : null}
      {error ? <div className="alert alert-danger">{error}</div> : null}
      {state === 'failed' ? <div className="alert alert-danger">{message}</div> : (
        <div className="table-wrap">
          {shown.length === 0 ? <div className="empty-state">{state === 'loading' ? 'Loading...' : 'Nothing to show.'}</div> : (
            <table className="data-table">
              <thead><tr>{table.columns.map((c) => <th key={c.key}>{c.label}</th>)}{actions.length ? <th>Actions</th> : null}</tr></thead>
              <tbody>{shown.map((row, i) => <tr key={String(row.id ?? row.customerId ?? i)}>{table.columns.map((c) => <td key={c.key}>{cell(row, c)}</td>)}{actions.length ? <td>{actions.filter((a) => !a.when || a.when(row)).map((a) => <button key={a.label} type="button" className="btn btn-sm" disabled={busy} onClick={() => start(a, row)}>{a.label}</button>)}</td> : null}</tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

export function RegisterPage({ id }: { id: keyof typeof REGISTERS }) {
  const register = REGISTERS[id];
  return (
    <div>
      <div className="page-header"><div><h1 className="page-title">{register.title}</h1>{(register.tables as Table[]).some((t) => t.actions) ? null : <p className="page-subtitle">Read only.</p>}</div></div>
      {register.tables.map((table) => <RegisterTable key={`${id}-${table.title}`} table={table} />)}
    </div>
  );
}
