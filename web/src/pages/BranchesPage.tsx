import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { ApiError } from '../api/client';
import { branchesApi, inventoryApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import type { LocationType, Warehouse } from '../types/api';

const LOCATION_TYPES: LocationType[] = ['WAREHOUSE', 'BAKERY', 'OUTLET', 'QC_WAREHOUSE', 'OTHER'];

export function BranchesPage() {
  const { branches, activeBranchId, refreshBranches } = useAuth();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modal, setModal] = useState<'branch' | 'warehouse' | null>(null);
  const [saving, setSaving] = useState(false);

  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [countryCode, setCountryCode] = useState('NG');
  const [currencyCode, setCurrencyCode] = useState('NGN');
  const [city, setCity] = useState('');

  const [whName, setWhName] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whType, setWhType] = useState<LocationType>('WAREHOUSE');
  const [whBranchId, setWhBranchId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      await refreshBranches();
      const rows = await inventoryApi.listWarehouses();
      setWarehouses(rows);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load branches and locations.');
    } finally {
      setLoading(false);
    }
  }, [refreshBranches]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreateBranch(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await branchesApi.create({
        name: branchName.trim(),
        code: branchCode.trim().toUpperCase(),
        countryCode: countryCode.trim().toUpperCase(),
        operatingCurrencyCode: currencyCode.trim().toUpperCase(),
        city: city.trim() || undefined,
      });
      setModal(null);
      setBranchName('');
      setBranchCode('');
      setCity('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create branch.');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateWarehouse(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await inventoryApi.createWarehouse({
        name: whName.trim(),
        code: whCode.trim() || undefined,
        type: whType,
        branchId: whBranchId || activeBranchId || undefined,
      });
      setModal(null);
      setWhName('');
      setWhCode('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create location.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Branches &amp; Locations</h1>
          <p className="page-subtitle">Manage company branches and stock locations (warehouses, bakeries, outlets).</p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn" onClick={() => setModal('warehouse')}>
            <Plus size={15} />
            <span>New location</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModal('branch')}>
            <Plus size={15} />
            <span>New branch</span>
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-danger">{error}</div> : null}

      <div className="card mb-16">
        <div className="card-header">
          <h2 className="card-title">Branches ({branches.length})</h2>
        </div>
        <div className="table-wrap">
          {branches.length === 0 ? (
            <div className="empty-state">{loading ? 'Loading branches...' : 'No branches found.'}</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Country</th>
                  <th>Currency</th>
                  <th>City</th>
                </tr>
              </thead>
              <tbody>
                {branches.map((b) => (
                  <tr key={b.id}>
                    <td className="mono">{b.code}</td>
                    <td>{b.name}</td>
                    <td>{b.countryCode}</td>
                    <td className="mono">{b.operatingCurrencyCode}</td>
                    <td>{b.city || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Stock Locations ({warehouses.length})</h2>
        </div>
        <div className="table-wrap">
          {warehouses.length === 0 ? (
            <div className="empty-state">{loading ? 'Loading locations...' : 'No stock locations found.'}</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Role</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {warehouses.map((w) => (
                  <tr key={w.id}>
                    <td className="mono">{w.code}</td>
                    <td>{w.name}</td>
                    <td>{w.type.replace(/_/g, ' ')}</td>
                    <td>{w.isCentral ? <StatusBadge status="ACTIVE" /> : 'Standard'}</td>
                    <td>
                      <StatusBadge status={w.isActive === false ? 'INACTIVE' : 'ACTIVE'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {modal === 'branch' ? (
        <Modal title="New branch" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={handleCreateBranch}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="branchName">Branch name</label>
                <input
                  id="branchName"
                  className="input"
                  required
                  minLength={2}
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="branchCode">Code</label>
                <input
                  id="branchCode"
                  className="input"
                  required
                  minLength={2}
                  maxLength={20}
                  placeholder="LAG-01"
                  value={branchCode}
                  onChange={(e) => setBranchCode(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="countryCode">Country (ISO-2)</label>
                <input
                  id="countryCode"
                  className="input"
                  required
                  minLength={2}
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="currencyCode">Currency (ISO-3)</label>
                <input
                  id="currencyCode"
                  className="input"
                  required
                  minLength={3}
                  maxLength={3}
                  value={currencyCode}
                  onChange={(e) => setCurrencyCode(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="branchCity">City (optional)</label>
                <input
                  id="branchCity"
                  className="input"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Creating...' : 'Create branch'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'warehouse' ? (
        <Modal title="New stock location" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={handleCreateWarehouse}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="whName">Location name</label>
                <input
                  id="whName"
                  className="input"
                  required
                  minLength={2}
                  value={whName}
                  onChange={(e) => setWhName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="whCode">Code (optional)</label>
                <input
                  id="whCode"
                  className="input"
                  placeholder="Auto-assigned if blank"
                  value={whCode}
                  onChange={(e) => setWhCode(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="whType">Type</label>
                <select
                  id="whType"
                  className="select"
                  value={whType}
                  onChange={(e) => setWhType(e.target.value as LocationType)}
                >
                  {LOCATION_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="whBranch">Branch</label>
                <select
                  id="whBranch"
                  className="select"
                  value={whBranchId || activeBranchId}
                  onChange={(e) => setWhBranchId(e.target.value)}
                >
                  <option value="">Head office (default)</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Creating...' : 'Create location'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
