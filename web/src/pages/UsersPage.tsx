import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../types/api';

interface Member {
  userId: string;
  role: UserRole;
  isActive: boolean;
  user: { email: string; firstName: string; lastName: string; isActive: boolean };
}

const label = (r: UserRole) => r.charAt(0) + r.slice(1).toLowerCase();
const EMPTY = { firstName: '', lastName: '', email: '', initialPassword: '', role: 'STAFF' as UserRole };

export function UsersPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Member[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);

  // Presentation only: the backend enforces every one of these rules.
  const isOwner = user?.role === 'OWNER';
  const canManage = isOwner || user?.role === 'ADMIN';
  const roles: UserRole[] = isOwner ? ['ADMIN', 'MANAGER', 'ACCOUNTANT', 'STAFF'] : ['MANAGER', 'ACCOUNTANT', 'STAFF'];
  const editable = (m: Member) => canManage && m.role !== 'OWNER' && (isOwner || m.role !== 'ADMIN') && m.userId !== user?.id;

  const load = useCallback(async () => {
    try { setRows(await apiRequest<Member[]>('/users')); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load users.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function send(path: string, method: 'POST' | 'PATCH', body?: unknown) {
    setBusy(true); setError('');
    try { await apiRequest(path, { method, body }); await load(); return true; }
    catch (err) { setError(err instanceof ApiError ? err.message : 'The change could not be saved.'); return false; }
    finally { setBusy(false); }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (await send('/users', 'POST', form)) { setOpen(false); setForm(EMPTY); }
  }

  const field = (key: 'firstName' | 'lastName' | 'email' | 'initialPassword', text: string, type: string, min = 1, max = 80) => (
    <div className="field">
      <label htmlFor={key}>{text}</label>
      <input id={key} className="input" type={type} required minLength={min} maxLength={max} autoComplete={type === 'password' ? 'new-password' : 'off'}
        value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </div>
  );

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Users</h1>
          <p className="page-subtitle">Sign-in accounts for managers, supervisors, quality staff and anyone who needs their own login.</p>
        </div>
        {canManage ? <button type="button" className="btn btn-primary" onClick={() => { setError(''); setOpen(true); }}><Plus size={15} /><span>New user</span></button> : null}
      </div>
      {error && !open ? <div className="alert alert-danger">{error}</div> : null}
      <div className="card">
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.userId}>
                  <td>{m.user.firstName} {m.user.lastName}</td>
                  <td>{m.user.email}</td>
                  <td>{editable(m) ? (
                    <select className="select" aria-label={`Role for ${m.user.email}`} value={m.role} disabled={busy}
                      onChange={(e) => void send(`/users/${encodeURIComponent(m.userId)}/role`, 'PATCH', { role: e.target.value })}>
                      {roles.map((r) => <option key={r} value={r}>{label(r)}</option>)}
                    </select>
                  ) : label(m.role)}</td>
                  <td><StatusBadge status={m.isActive && m.user.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                  <td>{editable(m) ? (
                    <button type="button" className="btn btn-sm" disabled={busy}
                      onClick={() => void send(`/users/${encodeURIComponent(m.userId)}/${m.isActive ? 'deactivate' : 'reactivate'}`, 'POST')}>
                      {m.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  ) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {open ? (
        <Modal title="New user" onClose={() => setOpen(false)}>
          <form className="auth-form" onSubmit={create}>
            {error ? <div className="alert alert-danger">{error}</div> : null}
            {field('firstName', 'First name', 'text')}
            {field('lastName', 'Last name', 'text')}
            {field('email', 'Email', 'email', 3, 254)}
            {field('initialPassword', 'Temporary password (12+ characters)', 'password', 12, 128)}
            <div className="field">
              <label htmlFor="role">Role</label>
              <select id="role" className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
                {roles.map((r) => <option key={r} value={r}>{label(r)}</option>)}
              </select>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>Create user</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
