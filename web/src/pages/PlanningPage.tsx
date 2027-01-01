import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { inventoryApi, productionApi, productsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import type { PlanOverview, PlanStatus, Product, ProductionPlan, Warehouse } from '../types/api';

const STATUS: Record<PlanStatus, { label: string; badge: string }> = {
  DRAFT: { label: 'Draft', badge: 'badge badge-neutral' },
  PLANNED: { label: 'Planned', badge: 'badge badge-warn' },
  IN_PROGRESS: { label: 'In progress', badge: 'badge badge-info' },
  COMPLETED: { label: 'Completed', badge: 'badge badge-ok' },
  CANCELLED: { label: 'Cancelled', badge: 'badge badge-neutral' },
};
const STEP: Partial<Record<PlanStatus, { to: PlanStatus; label: string }>> = {
  DRAFT: { to: 'PLANNED', label: 'Plan' },
  PLANNED: { to: 'IN_PROGRESS', label: 'Start' },
  IN_PROGRESS: { to: 'COMPLETED', label: 'Complete' },
};
const isOpen = (p: ProductionPlan) => p.status !== 'COMPLETED' && p.status !== 'CANCELLED';
const short = (p: ProductionPlan) => p.materials.filter((m) => Number(m.shortage) > 0).length;

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function PlanningPage() {
  const { user } = useAuth();
  // Presentation only: the server decides who may change a plan.
  const canWrite = ['OWNER', 'ADMIN', 'MANAGER'].includes(user?.role || '');
  const [data, setData] = useState<PlanOverview>({ plans: [], combined: [] });
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [qty, setQty] = useState('100');
  const [dueDate, setDueDate] = useState(tomorrow);
  const [notes, setNotes] = useState('');
  const [viewing, setViewing] = useState<ProductionPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [overview, items, places] = await Promise.all([productionApi.plans(), productsApi.list(false), inventoryApi.listWarehouses(false)]);
      setData(overview);
      const finished = items.filter((p) => p.kind === 'PRODUCT');
      setProducts(finished);
      setWarehouses(places);
      setProductId((v) => v || finished[0]?.id || '');
      setWarehouseId((v) => v || places.find((w) => w.type === 'BAKERY')?.id || places[0]?.id || '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load production plans.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the plan.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    const ok = await act(() => productionApi.createPlan({ warehouseId, productId, variantId: variantId || undefined, qty: Number(qty), dueDate, notes: notes.trim() || undefined }));
    if (ok) setNotes('');
  }

  const move = (p: ProductionPlan, to: PlanStatus) => {
    if (to === 'CANCELLED' && !window.confirm(`Cancel plan ${p.no}? This cannot be undone.`)) return;
    void act(() => productionApi.setPlanStatus(p.id, to));
  };

  const open = data.plans.filter(isOpen);
  const sizes = products.find((p) => p.id === productId)?.variants?.filter((v) => v.isActive !== false) ?? [];
  const shortages = data.combined.filter((m) => Number(m.shortage) > 0).length;

  return (
    <div>
      <div className="page-header">
        <div><h1 className="page-title">Manufacturing planning</h1><p className="page-subtitle">Check what a job needs against usable stock. A plan never moves stock: record the production run and link it to the plan.</p></div>
      </div>
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <div className="kpi-row">
        <div className="kpi"><span>Open jobs</span><strong>{open.length}</strong><small>Draft, planned or in progress</small></div>
        <div className="kpi"><span>Planned units</span><strong>{formatNumber(open.reduce((t, p) => t + Number(p.qty), 0))}</strong><small>Across open jobs</small></div>
        <div className="kpi warn"><span>Material shortages</span><strong>{shortages}</strong><small>Materials short at a location</small></div>
      </div>

      {canWrite ? (
        <div className="card mb-16"><div className="card-body">
          <form onSubmit={create}>
            <div className="form-grid">
              <div className="field"><label htmlFor="planProduct">Product</label><select id="planProduct" className="select" required value={productId} onChange={(e) => { setProductId(e.target.value); setVariantId(''); }}>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
              {sizes.length ? <div className="field"><label htmlFor="planSize">Size</label><select id="planSize" className="select" required value={variantId} onChange={(e) => setVariantId(e.target.value)}><option value="">Choose a size</option>{sizes.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div> : null}
              <div className="field"><label htmlFor="planQty">Planned quantity</label><input id="planQty" className="input" type="number" min="0.000001" step="any" required value={qty} onChange={(e) => setQty(e.target.value)} /></div>
              <div className="field"><label htmlFor="planPlace">Bakery</label><select id="planPlace" className="select" required value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
              <div className="field"><label htmlFor="planDue">Due date</label><input id="planDue" className="input" type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
              <div className="field"><label htmlFor="planNotes">Notes (optional)</label><input id="planNotes" className="input" maxLength={240} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy || !productId || !warehouseId}>Create plan</button>
          </form>
        </div></div>
      ) : null}

      <div className="card mb-16">
        <div className="card-header"><h2 className="card-title">Combined material requirements</h2></div>
        <div className="table-wrap">
          {data.combined.length ? (
            <table className="data-table"><thead><tr><th>Bakery</th><th>Material</th><th>Required</th><th>Usable stock</th><th>Shortage</th></tr></thead><tbody>
              {data.combined.map((m) => <tr key={`${m.warehouseId}:${m.materialId}`}><td>{m.warehouseName}</td><td>{m.name}</td><td>{formatNumber(m.need)} {m.unit}</td><td>{formatNumber(m.available)} {m.unit}</td><td>{Number(m.shortage) > 0 ? <span className="badge badge-danger">{formatNumber(m.shortage)} {m.unit}</span> : '0'}</td></tr>)}
            </tbody></table>
          ) : <p className="muted card-body">No open demand with a recipe.</p>}
        </div>
      </div>

      <div className="card">
        <div className="card-header"><h2 className="card-title">Production schedule</h2></div>
        <div className="table-wrap">
          {loading ? <p className="muted card-body">Loading…</p> : data.plans.length ? (
            <table className="data-table"><thead><tr><th>Plan</th><th>Due</th><th>Bakery</th><th>Product</th><th>Planned</th><th>Made</th><th>Materials</th><th>Status</th><th>Actions</th></tr></thead><tbody>
              {data.plans.map((p) => {
                const step = STEP[p.status];
                return (
                  <tr key={p.id}>
                    <td><span className="mono">{p.no}</span><div className="muted">{p.notes}</div></td>
                    <td>{p.dueDate}</td>
                    <td>{p.warehouse.name}</td>
                    <td>{p.product.name}{p.variant ? ` · ${p.variant.label}` : ''}</td>
                    <td>{formatNumber(p.qty)}</td>
                    <td>{formatNumber(p.madeQty)}{p.runCount ? <span className="muted"> ({p.runCount} run{p.runCount === 1 ? '' : 's'})</span> : null}</td>
                    <td>{!isOpen(p) ? '—' : p.recipeError ? <span className="badge badge-danger">{p.recipeError}</span> : !p.hasRecipe ? 'No recipe' : <button type="button" className="link-btn" onClick={() => setViewing(p)}>{short(p) ? `${short(p)} short` : 'Covered'}</button>}</td>
                    <td><span className={STATUS[p.status].badge}>{STATUS[p.status].label}</span></td>
                    <td>{canWrite && step ? <div className="toolbar"><button type="button" className="btn btn-sm" disabled={busy} onClick={() => move(p, step.to)}>{step.label}</button><button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => move(p, 'CANCELLED')}>Cancel</button></div> : null}</td>
                  </tr>
                );
              })}
            </tbody></table>
          ) : <p className="muted card-body">No production plans yet.</p>}
        </div>
      </div>

      {viewing ? (
        <Modal title={`Materials for ${viewing.no}`} onClose={() => setViewing(null)}>
          <div className="table-wrap"><table className="data-table"><thead><tr><th>Material</th><th>Required</th><th>Usable stock</th><th>Shortage</th></tr></thead><tbody>
            {viewing.materials.map((m) => <tr key={m.materialId}><td>{m.name}</td><td>{formatNumber(m.need)} {m.unit}</td><td>{formatNumber(m.available)} {m.unit}</td><td>{formatNumber(m.shortage)}</td></tr>)}
          </tbody></table></div>
          <p className="muted">This plan on its own. Other open plans may use the same stock: see the combined table.</p>
        </Modal>
      ) : null}
    </div>
  );
}
