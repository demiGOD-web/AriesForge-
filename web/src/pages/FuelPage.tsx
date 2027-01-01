import { useCallback, useEffect, useState } from 'react';
import { apiRequest, unwrapList } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface Fuel { id: string; vehicleId: string; loggedOn: string; litres: string | number; cost: string | number; paidWith?: string | null; enteredBy: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; rejectReason?: string | null; journalNumber?: string | null }
interface Vehicle { id: string; name: string; plate: string }

const num = (v: string | number) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
const text = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.');

export function FuelPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Fuel[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const canPost = ['OWNER', 'ADMIN', 'ACCOUNTANT'].includes(user?.role ?? '');

  const booked = (r?: { journalNumber?: string; reason?: string }) => (r?.journalNumber ? `Posted to the accounts as ${r.journalNumber}.` : `Not in the accounts yet. ${r?.reason ?? ''}`);

  async function post(f: Fuel) {
    setBusy(f.id);
    setError('');
    setNotice('');
    try {
      setNotice(booked(await apiRequest(`/fleet/fuel-logs/${encodeURIComponent(f.id)}/post`, { method: 'POST', body: {} })));
    } catch (err) {
      setError(text(err));
    }
    await load();
    setBusy('');
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Pending entries are asked for on their own so that a long history cannot push them off the list.
      const [pending, latest, fleet] = await Promise.all([
        apiRequest<unknown>('/fleet/fuel-logs?status=PENDING'),
        apiRequest<unknown>('/fleet/fuel-logs'),
        apiRequest<unknown>('/fleet/vehicles'),
      ]);
      setRows([...unwrapList<Fuel>(pending), ...unwrapList<Fuel>(latest).filter((f) => f.status !== 'PENDING')]);
      setVehicles(unwrapList<Vehicle>(fleet));
    } catch (err) {
      setError(text(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function decide(f: Fuel, action: 'approve' | 'reject') {
    const reason = (reasons[f.id] ?? '').trim();
    if (action === 'reject' && !reason) { setError('Enter a reason to reject.'); return; }
    setBusy(f.id);
    setError('');
    setNotice('');
    try {
      const done = await apiRequest<{ books?: { journalNumber?: string; reason?: string } }>(`/fleet/fuel-logs/${encodeURIComponent(f.id)}/${action}`, { method: 'POST', body: action === 'reject' ? { reason } : {} });
      if (action === 'approve') setNotice(`Approved. ${booked(done.books)}`);
    } catch (err) {
      setError(text(err));
    }
    // Reload after a failure too: someone else may have decided the entry first.
    await load();
    setBusy('');
  }

  const vehicle = (id: string) => {
    const v = vehicles.find((x) => x.id === id);
    return v ? `${v.name} (${v.plate})` : 'Unknown vehicle';
  };
  const pending = rows.filter((f) => f.status === 'PENDING');
  const decided = rows.filter((f) => f.status !== 'PENDING');
  const details = (f: Fuel) => (
    <>
      <td>{f.loggedOn.slice(0, 10)}</td><td>{vehicle(f.vehicleId)}</td>
      <td className="text-right">{num(f.litres)}</td><td className="text-right">{num(f.cost)}</td><td>{f.paidWith || '—'}</td>
    </>
  );
  const head = <><th>Date</th><th>Vehicle</th><th className="text-right">Litres</th><th className="text-right">Cost</th><th>Paid from</th></>;

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Fuel approvals</h1>
        <button type="button" className="btn" onClick={() => { setError(''); void load(); }} disabled={loading || !!busy}>Refresh</button>
      </div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      {notice ? <div className="alert alert-ok">{notice}</div> : null}
      <div className="card">
        <div className="card-header"><h2 className="section-title">Waiting for approval ({pending.length})</h2></div>
        <div className="table-wrap">
          {pending.length === 0 ? <div className="empty-state">{loading ? 'Loading...' : 'Nothing is waiting.'}</div> : (
            <table className="data-table">
              <thead><tr>{head}<th>Reason if rejecting</th><th /></tr></thead>
              <tbody>{pending.map((f) => (
                <tr key={f.id}>
                  {details(f)}
                  {f.enteredBy === user?.id ? <td colSpan={2} className="muted">You entered this, so someone else must decide.</td> : (
                    <>
                      <td><input className="input" maxLength={200} aria-label="Reason if rejecting" placeholder="Required to reject" value={reasons[f.id] ?? ''} onChange={(e) => setReasons((r) => ({ ...r, [f.id]: e.target.value }))} /></td>
                      <td className="text-right">
                        <button type="button" className="btn btn-sm btn-primary" disabled={!!busy} onClick={() => void decide(f, 'approve')}>Approve</button>{' '}
                        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void decide(f, 'reject')}>Reject</button>
                      </td>
                    </>
                  )}
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      </div>
      <div className="card">
        <div className="card-header"><h2 className="section-title">Recently decided</h2></div>
        <div className="table-wrap">
          {decided.length === 0 ? <div className="empty-state">{loading ? 'Loading...' : 'Nothing decided yet.'}</div> : (
            <table className="data-table">
              <thead><tr>{head}<th>Status</th><th>Reason</th><th>Accounts</th></tr></thead>
              <tbody>{decided.map((f) => <tr key={f.id}>{details(f)}<td>{f.status}</td><td>{f.rejectReason || '—'}</td><td>{f.journalNumber ?? (f.status === 'APPROVED' && canPost ? <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void post(f)}>Post to accounts</button> : '—')}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
