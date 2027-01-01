import { useCallback, useEffect, useState } from 'react';
import { apiRequest, unwrapList } from '../api/client';
import { REGISTERS, type Column, type Table } from '../registers';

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
      {state === 'failed' ? <div className="alert alert-danger">{message}</div> : (
        <div className="table-wrap">
          {shown.length === 0 ? <div className="empty-state">{state === 'loading' ? 'Loading...' : 'Nothing to show.'}</div> : (
            <table className="data-table">
              <thead><tr>{table.columns.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
              <tbody>{shown.map((row, i) => <tr key={String(row.id ?? row.customerId ?? i)}>{table.columns.map((c) => <td key={c.key}>{cell(row, c)}</td>)}</tr>)}</tbody>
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
      <div className="page-header"><div><h1 className="page-title">{register.title}</h1><p className="page-subtitle">View only for now.</p></div></div>
      {register.tables.map((table) => <RegisterTable key={`${id}-${table.title}`} table={table} />)}
    </div>
  );
}
