import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Calculator } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client';
import { inventoryApi, productionApi, productsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatDate, formatNumber } from '../components/StatusBadge';
import type { Product, ProductionPlan, ProductionRun, ProductionSuggestion, Warehouse } from '../types/api';

export function ProductionPage() {
  const [runs, setRuns] = useState<ProductionRun[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [warehouseId, setWarehouseId] = useState('');
  const [productId, setProductId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [qtyOut, setQtyOut] = useState('1');
  const [plannedQty, setPlannedQty] = useState('');
  const [plans, setPlans] = useState<ProductionPlan[]>([]);
  const [planId, setPlanId] = useState('');
  const [rejectedQty, setRejectedQty] = useState('');
  const [tab, setTab] = useState<'runs' | 'yield'>('runs');
  const [notes, setNotes] = useState('');
  const [madeOn, setMadeOn] = useState('');
  const [detail, setDetail] = useState<ProductionRun | null>(null);
  const [detailError, setDetailError] = useState('');

  async function showRun(id: string) {
    setDetailError('');
    try {
      setDetail(await apiRequest<ProductionRun>(`/production/runs/${id}`));
    } catch (err) {
      setDetail(null);
      setDetailError(err instanceof Error ? err.message : 'Could not load that run.');
    }
  }
  const [suggestion, setSuggestion] = useState<ProductionSuggestion | null>(null);
  const [actualQtys, setActualQtys] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const allRuns = async () => {
        const out: ProductionRun[] = [];
        for (let skip = 0; ; skip += 500) {
          const page = await productionApi.listRuns({ warehouseId: warehouseFilter !== 'ALL' ? warehouseFilter : undefined, take: 500, skip });
          out.push(...page);
          if (page.length < 500) return out;
        }
      };
      const [runRows, whRows, productRows] = await Promise.all([
        allRuns(),
        inventoryApi.listWarehouses(false),
        productsApi.list(false),
      ]);
      setRuns(runRows);
      setWarehouses(whRows);
      setProducts(productRows);
      setWarehouseId((prev) => prev || whRows.find((w) => w.type === 'BAKERY')?.id || whRows[0]?.id || '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load production runs.');
    } finally {
      setLoading(false);
    }
  }, [warehouseFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const finishedProducts = useMemo(() => products.filter((p) => p.kind === 'PRODUCT'), [products]);
  const selectedProduct = useMemo(
    () => finishedProducts.find((p) => p.id === productId) ?? null,
    [finishedProducts, productId],
  );

  // Open plans are loaded when the form opens; a run can be posted without one.
  useEffect(() => {
    if (!open) return;
    setPlanId('');
    productionApi.plans().then((o) => setPlans(o.plans.filter((p) => p.status === 'PLANNED' || p.status === 'IN_PROGRESS'))).catch(() => setPlans([]));
  }, [open]);
  const matchingPlans = plans.filter((p) => p.warehouse.id === warehouseId && p.product.id === productId && (p.variant?.id || '') === variantId);
  const linkedPlanId = matchingPlans.some((p) => p.id === planId) ? planId : '';

  async function handleSuggest() {
    if (!productId || !(Number(qtyOut) > 0)) {
      setError('Select a product and enter a valid output quantity first.');
      return;
    }
    setSuggesting(true);
    setError('');
    try {
      const res = await productionApi.suggest({
        productId,
        variantId: variantId || undefined,
        qty: Number(qtyOut) + Number(rejectedQty || 0),
      });
      setSuggestion(res);
      const nextQtys: Record<string, string> = {};
      for (const line of res.lines) {
        nextQtys[line.materialId] = line.qty;
      }
      setActualQtys(nextQtys);
    } catch (err) {
      setSuggestion(null);
      setError(err instanceof ApiError ? err.message : 'Could not calculate recipe usage.');
    } finally {
      setSuggesting(false);
    }
  }

  async function handleCreateRun(e: FormEvent) {
    e.preventDefault();
    if (!warehouseId || !productId || !(Number(qtyOut) > 0)) {
      setError('Select a location, product, and valid quantity made.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const customLines = suggestion
        ? suggestion.lines.map((l) => ({
            materialId: l.materialId,
            qty: Number(actualQtys[l.materialId] ?? l.qty),
          }))
        : undefined;

      await productionApi.createRun({
        warehouseId,
        productId,
        variantId: variantId || undefined,
        planId: linkedPlanId || undefined,
        qtyOut: Number(qtyOut),
        plannedQty: plannedQty ? Number(plannedQty) : undefined,
        rejectedQty: rejectedQty ? Number(rejectedQty) : undefined,
        lines: customLines,
        notes: notes.trim() || undefined,
        producedAt: madeOn ? new Date(`${madeOn}T12:00:00`).toISOString() : undefined,
      });

      setOpen(false);
      setProductId('');
      setVariantId('');
      setQtyOut('1');
      setPlannedQty('');
      setRejectedQty('');
      setNotes('');
      setMadeOn('');
      setSuggestion(null);
      setActualQtys({});
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not post production run.');
    } finally {
      setSaving(false);
    }
  }

  const sum = (list: ProductionRun[], f: (r: ProductionRun) => number) => list.reduce((t, r) => t + f(r), 0);
  const planned = runs.filter((r) => Number(r.plannedQty) > 0);
  const plannedTotal = sum(planned, (r) => Number(r.plannedQty));
  const goodPct = plannedTotal ? (sum(planned, (r) => Number(r.qtyOut)) / plannedTotal) * 100 : null;
  const today = new Date().toDateString();
  return (
    <div>
      {detailError ? <div className="alert alert-danger">{detailError}</div> : null}
      {detail ? (
        <div className="card">
          <div className="card-header">
            <h2 className="section-title">Materials used: {detail.no || detail.id.slice(0, 8)}</h2>
            <button type="button" className="btn btn-sm" onClick={() => setDetail(null)}>Close</button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Material</th><th>Recipe says</th><th>Actually used</th></tr></thead>
              <tbody>{(detail.lines ?? []).map((l) => <tr key={l.materialId}><td>{l.material?.name ?? l.materialId}</td><td>{Number(l.plannedQty)}</td><td>{Number(l.actualQty)} {l.material?.unit ?? ''}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      ) : null}
      <div className="page-header">
        <div><h1 className="page-title">Production</h1><p className="page-subtitle">Runs consume raw material and add finished goods. Yield is good output against plan.</p></div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => setTab(tab === 'yield' ? 'runs' : 'yield')}>{tab === 'yield' ? 'Runs' : 'Yield & variance'}</button>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>New production run</button>
        </div>
      </div>
      {error && !open ? <div className="alert alert-danger">{error}</div> : null}
      <div className="kpi-row">
        <div className="kpi"><span>Runs recorded</span><strong>{runs.length}</strong><small>{runs.filter((r) => new Date(r.producedAt || r.createdAt || 0).toDateString() === today).length} today</small></div>
        <div className="kpi"><span>Units produced</span><strong>{formatNumber(sum(runs, (r) => Number(r.qtyOut)))}</strong><small>Good output</small></div>
        <div className="kpi"><span>Good yield</span><strong>{goodPct === null ? '—' : `${goodPct.toFixed(1)}%`}</strong><small>{plannedTotal ? `of ${formatNumber(plannedTotal)} planned` : 'No planned quantities yet'}</small></div>
        <div className="kpi warn"><span>Rejected</span><strong>{formatNumber(sum(runs, (r) => Number(r.rejectedQty || 0)))}</strong><small>Units spoilt in runs</small></div>
      </div>
      <div className="toolbar mb-16"><select
              className="select"
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
            >
              <option value="ALL">All locations</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </select></div>
      <div className="card"><div className="table-wrap">
        {loading ? <p className="muted">Loading…</p> : (
          <table className="data-table"><thead><tr><th>Run</th><th>Date</th><th>Location</th><th>Product</th><th>Planned</th><th>Good</th><th>Rejected</th><th>{tab === 'yield' ? 'Yield' : 'Unit cost'}</th>{tab === 'yield' ? <th>Short / over</th> : null}</tr></thead><tbody>
            {(tab === 'yield' ? planned : runs).map((run) => <tr key={run.id}><td className="mono"><button type="button" className="btn btn-sm" title="Show materials used" onClick={() => void showRun(run.id)}>{run.no || run.id.slice(0, 8)}</button></td><td>{formatDate(run.producedAt || run.createdAt)}</td><td>{run.warehouse?.name || run.warehouseId}</td><td>{run.product?.name || run.productId}</td><td>{run.plannedQty ? formatNumber(run.plannedQty) : '—'}</td><td>{formatNumber(run.qtyOut)}</td><td>{formatNumber(run.rejectedQty || 0)}</td><td>{tab === 'yield' ? `${((Number(run.qtyOut) / Number(run.plannedQty)) * 100).toFixed(1)}%` : formatNumber(run.unitCost)}</td>{tab === 'yield' ? <td>{formatNumber(Number(run.qtyOut) - Number(run.plannedQty))}</td> : null}</tr>)}
          </tbody></table>
        )}
      </div></div>

      {open ? (
        <Modal title="Record production run" onClose={() => setOpen(false)}>
          <form className="auth-form" onSubmit={handleCreateRun}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="prodLocation">Bakery / location</label>
                <select
                  id="prodLocation"
                  className="select"
                  required
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                >
                  <option value="">Select location...</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="prodProduct">Product</label>
                <select
                  id="prodProduct"
                  className="select"
                  required
                  value={productId}
                  onChange={(e) => {
                    setProductId(e.target.value);
                    setVariantId('');
                    setSuggestion(null);
                  }}
                >
                  <option value="">Select product...</option>
                  {finishedProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.sku})
                    </option>
                  ))}
                </select>
              </div>

              {selectedProduct?.variants && selectedProduct.variants.length > 0 ? (
                <div className="field">
                  <label htmlFor="prodVariant">Variant / size</label>
                  <select
                    id="prodVariant"
                    className="select"
                    value={variantId}
                    onChange={(e) => {
                      setVariantId(e.target.value);
                      setSuggestion(null);
                    }}
                  >
                    <option value="">Base recipe</option>
                    {selectedProduct.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {matchingPlans.length ? (
                <div className="field"><label htmlFor="prodPlan">For plan</label><select id="prodPlan" className="select" value={linkedPlanId} onChange={(e) => setPlanId(e.target.value)}><option value="">No plan</option>{matchingPlans.map((p) => <option key={p.id} value={p.id}>{p.no} · {formatNumber(p.qty)} due {p.dueDate}</option>)}</select></div>
              ) : null}
              <div className="field"><label htmlFor="prodPlanned">Planned quantity</label><input id="prodPlanned" className="input" type="number" step="any" min="0.000001" value={plannedQty} onChange={(e) => setPlannedQty(e.target.value)} /></div>
              <div className="field"><label htmlFor="prodRejected">Rejected in this run</label><input id="prodRejected" className="input" type="number" step="any" min="0" value={rejectedQty} onChange={(e) => { setRejectedQty(e.target.value); setSuggestion(null); }} /></div>
              <div className="field">
                <label htmlFor="prodQty">Good quantity made</label>
                <input
                  id="prodQty"
                  className="input"
                  type="number"
                  step="any"
                  min="0.000001"
                  required
                  value={qtyOut}
                  onChange={(e) => {
                    setQtyOut(e.target.value);
                    setSuggestion(null);
                  }}
                />
              </div>
            </div>

            <div>
              <button
                type="button"
                className="btn"
                disabled={suggesting || !productId}
                onClick={() => void handleSuggest()}
              >
                <Calculator size={15} />
                <span>{suggesting ? 'Calculating...' : 'Preview recipe usage & cost'}</span>
              </button>
            </div>

            {suggestion ? (
              <div className="field">
                <div className="summary-strip mb-12">
                  <div>
                    <div className="summary-item-label">Material cost</div>
                    <div className="summary-item-value">{formatNumber(suggestion.materialCost)}</div>
                  </div>
                  <div>
                    <div className="summary-item-label">Other cost</div>
                    <div className="summary-item-value">{formatNumber(suggestion.otherCost)}</div>
                  </div>
                  <div>
                    <div className="summary-item-label">Total cost</div>
                    <div className="summary-item-value">{formatNumber(suggestion.totalCost)}</div>
                  </div>
                  <div>
                    <div className="summary-item-label">Unit cost</div>
                    <div className="summary-item-value">{formatNumber(suggestion.unitCost)}</div>
                  </div>
                </div>

                <label>Actual materials used (adjust if different from recipe)</label>
                <div className="line-list">
                  {suggestion.lines.map((line) => (
                    <div key={line.materialId} className="line-row-compact">
                      <div>
                        <div>{line.name}</div>
                        <div className="mono muted">{line.sku || ''}</div>
                      </div>
                      <input
                        className="input"
                        type="number"
                        step="any"
                        min="0"
                        value={actualQtys[line.materialId] ?? line.qty}
                        onChange={(e) =>
                          setActualQtys((prev) => ({
                            ...prev,
                            [line.materialId]: e.target.value,
                          }))
                        }
                      />
                      <span className="muted">{line.unit || ''}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="prodDate">Date made (blank = now)</label>
              <input id="prodDate" className="input" type="date" value={madeOn} onChange={(e) => setMadeOn(e.target.value)} />
              <label htmlFor="prodNotes">Notes (optional)</label>
              <textarea
                id="prodNotes"
                className="textarea"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Posting run...' : 'Post production run'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
