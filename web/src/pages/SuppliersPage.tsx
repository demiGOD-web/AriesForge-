import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { ApiError } from '../api/client';
import { procurementApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import type { Supplier } from '../types/api';

export function SuppliersPage() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [reusesBatchCodes, setReusesBatchCodes] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await procurementApi.listSuppliers();
      setSuppliers(rows);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load suppliers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleSupplier(supplier: Supplier) {
    setSaving(true); setError('');
    try { await procurementApi.updateSupplier(supplier.id, { isActive: supplier.isActive === false }); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update supplier.'); }
    finally { setSaving(false); }
  }

  async function toggleBatchReuse(supplier: Supplier) {
    setSaving(true); setError('');
    try { await procurementApi.updateSupplier(supplier.id, { reusesBatchCodes: !supplier.reusesBatchCodes }); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update supplier batch settings.'); }
    finally { setSaving(false); }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await procurementApi.createSupplier({
        name: name.trim(),
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        paymentTermsDays: paymentTermsDays ? Number(paymentTermsDays) : undefined,
        reusesBatchCodes,
      });
      setOpen(false);
      setName('');
      setEmail('');
      setPhone('');
      setReusesBatchCodes(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create supplier.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Suppliers</h1>
          <p className="page-subtitle">Vendor directory backed by <span className="mono">/api/procurement/suppliers</span>.</p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
            <Plus size={15} />
            <span>New supplier</span>
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-danger">{error}</div> : null}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">All suppliers ({suppliers.length})</h2>
        </div>
        <div className="table-wrap">
          {suppliers.length === 0 ? (
            <div className="empty-state">{loading ? 'Loading suppliers...' : 'No suppliers yet.'}</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Phone</th>
                  <th>Email</th>
                  <th className="text-right">Terms (days)</th>
                  <th>Batch codes</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">{s.code || '—'}</td>
                    <td>{s.name}</td>
                    <td>{s.phone || '—'}</td>
                    <td>{s.email || '—'}</td>
                    <td className="text-right">{s.paymentTermsDays ?? '—'}</td>
                    <td><button type="button" className="btn btn-sm" disabled={saving} onClick={() => void toggleBatchReuse(s)}>{s.reusesBatchCodes ? 'Reuse allowed' : 'Unique codes'}</button></td>
                    <td><StatusBadge status={s.isActive === false ? 'INACTIVE' : 'ACTIVE'} /></td>
                    <td><button type="button" className="btn btn-sm" disabled={saving} onClick={() => void toggleSupplier(s)}>{s.isActive === false ? 'Reactivate' : 'Deactivate'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {open ? (
        <Modal title="New supplier" onClose={() => setOpen(false)}>
          <form className="auth-form" onSubmit={handleCreate}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="supName">Name</label>
                <input
                  id="supName"
                  className="input"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="supPhone">Phone</label>
                <input
                  id="supPhone"
                  className="input"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="supEmail">Email</label>
                <input
                  id="supEmail"
                  className="input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="supTerms">Payment terms (days)</label>
                <input
                  id="supTerms"
                  className="input"
                  type="number"
                  min="0"
                  max="365"
                  value={paymentTermsDays}
                  onChange={(e) => setPaymentTermsDays(e.target.value)}
                />
              </div>
            </div>
            <label className="toolbar"><input type="checkbox" checked={reusesBatchCodes} onChange={(e) => setReusesBatchCodes(e.target.checked)}/> This supplier reuses printed batch codes across deliveries</label>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Creating...' : 'Create supplier'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
