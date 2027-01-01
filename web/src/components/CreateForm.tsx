import { useState } from 'react';
import { apiRequest, unwrapList } from '../api/client';
import type { Create, Input } from '../registers';

type Choice = { id: string; name?: string; code?: string };
type Line = { productId: string; qty: string };

/** A "New ..." form. Drop-down lists are read each time it opens, so they are current. */
export function CreateForm({ create, onSaved }: { create: Create; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Record<string, Choice[]>>({});
  const [values, setValues] = useState<Record<string, string | string[]>>({});
  const [lines, setLines] = useState<Line[]>([{ productId: '', qty: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function start() {
    setOpen(true);
    setValues(Object.fromEntries(create.fields.filter((f) => f.options).map((f) => [f.key, f.options![0]])));
    setLines([{ productId: '', qty: '' }]);
    setError('');
    try {
      const paths = [...new Set(create.fields.flatMap((f) => (f.list ? [f.list] : [])))];
      const got = await Promise.all(paths.map(async (p) => [p, unwrapList<Choice>(await apiRequest<unknown>(p))] as const));
      setLists(Object.fromEntries(got));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the choices.');
    }
  }

  async function save() {
    if (busy) return;
    const sent: Record<string, unknown> = {};
    for (const f of create.fields) {
      let value: unknown = values[f.key];
      if (f.type === 'lines') value = lines.filter((l) => l.productId && Number(l.qty) > 0).map((l) => ({ productId: l.productId, qty: Number(l.qty) }));
      const empty = value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
      if (empty && !f.optional) { setError(`${f.label} is needed.`); return; }
      if (f.type === 'lines' && lines.some((l) => (l.productId || l.qty) && !(l.productId && Number(l.qty) > 0))) { setError('Each line needs an item and a quantity above zero.'); return; }
      if (!empty) sent[f.key] = f.type === 'number' ? Number(value) : value;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(create.path, { method: 'POST', body: create.body ? create.body(sent) : sent });
      setOpen(false);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  const label = (c: Choice) => c.name ?? c.code ?? c.id;
  const choices = (f: Input) => (lists[f.list ?? ''] ?? []).map((c) => <option key={c.id} value={c.id}>{label(c)}</option>);
  const set = (key: string, value: string | string[]) => setValues((v) => ({ ...v, [key]: value }));
  const setLine = (i: number, change: Partial<Line>) => setLines((all) => all.map((l, n) => (n === i ? { ...l, ...change } : l)));

  function control(f: Input) {
    const text = (values[f.key] as string) ?? '';
    if (f.type === 'lines') {
      return (
        <div key={f.key}>
          <span>{f.label}</span>
          {lines.map((l, i) => (
            <div className="toolbar" key={i}>
              <select className="select" aria-label="Item" value={l.productId} onChange={(e) => setLine(i, { productId: e.target.value })}><option value="">Item...</option>{choices(f)}</select>
              <input className="input" type="number" min="0" step="any" aria-label="Quantity" placeholder="Quantity" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />
            </div>
          ))}
          <button type="button" className="btn btn-sm" onClick={() => setLines((all) => [...all, { productId: '', qty: '' }])}>Add item</button>
        </div>
      );
    }
    if (f.type === 'multi') {
      // Tapping adds a stop to the end, which keeps the order; this works on touch screens.
      const picked = (values[f.key] as string[]) ?? [];
      return (
        <div key={f.key} className="toolbar">
          <select className="select" aria-label={f.label} value="" onChange={(e) => set(f.key, [...picked, e.target.value])}>
            <option value="" disabled>{f.label}...</option>{choices(f)}
          </select>
          {picked.map((id, i) => (
            <button type="button" className="btn btn-sm" key={`${id}-${i}`} onClick={() => set(f.key, picked.filter((_, n) => n !== i))}>
              {i + 1}. {label((lists[f.list ?? ''] ?? []).find((c) => c.id === id) ?? { id })} ×
            </button>
          ))}
        </div>
      );
    }
    return (
      <label key={f.key}>
        <span>{f.label}{f.optional ? ' (optional)' : ''}</span>
        {f.list || f.options ? (
          <select className="select" value={text} onChange={(e) => set(f.key, e.target.value)}>
            {f.list ? <option value="">Choose...</option> : null}
            {f.list ? choices(f) : f.options!.map((o) => <option key={o}>{o}</option>)}
          </select>
        ) : (
          <input className="input" type={f.type ?? 'text'} value={text} onChange={(e) => set(f.key, e.target.value)} />
        )}
      </label>
    );
  }

  if (!open) return <button type="button" className="btn btn-sm btn-primary" onClick={() => void start()}>{create.label}</button>;
  return (
    <div role="group" aria-label={create.label}>
      <strong>{create.label}</strong>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>{create.fields.map(control)}</div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving...' : 'Save'}</button>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setOpen(false)}>Close</button>
    </div>
  );
}
