import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Calculator, Plus, RefreshCw } from 'lucide-react';
import { ApiError } from '../api/client';
import { inventoryApi, productionApi, productsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatDate, formatNumber } from '../components/StatusBadge';
import type { Product, ProductionRun, ProductionSuggestion, Warehouse } from '../types/api';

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
  const [notes, setNotes] = useState('');
  const [suggestion, setSuggestion] = useState<ProductionSuggestion | null>(null);
  const [actualQtys, setActualQtys] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [runRows, whRows, productRows] = await Promise.all([
        productionApi.listRuns({
          warehouseId: warehouseFilter !== 'ALL' ? warehouseFilter : undefined,
        }),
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
        qty: Number(qtyOut),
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
        qtyOut: Number(qtyOut),
        lines: customLines,
        notes: notes.trim() || undefined,
      });

      setOpen(false);
      setProductId('');
      setVariantId('');
      setQtyOut('1');
      setNotes('');
      setSuggestion(null);
      setActualQtys({});
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not post production run.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Production Runs</h1>
          <p className="page-subtitle">
            Append-only production backed by <span className="mono">/api/production/runs</span> — deducts materials and receives finished goods atomically.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
            <Plus size={15} />
            <span>Record run</span>
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-danger">{error}</div> : null}

      <div className="card">
        <div className="card-header">
          <div className="toolbar">
            <select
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
            </select>
          </div>
          <span className="muted">{runs.length} runs</span>
        </div>

        <div className="table-wrap">
          {runs.length === 0 ? (
            <div className="empty-state">
              {loading ? 'Loading production runs...' : 'No production runs recorded yet.'}
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Run #</th>
                  <th>Location</th>
                  <th>Product</th>
                  <th className="text-right">Qty out</th>
                  <th className="text-right">Material cost</th>
                  <th className="text-right">Total cost</th>
                  <th className="text-right">Unit cost</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>{formatDate(run.producedAt || run.createdAt)}</td>
                    <td className="mono">{run.no || run.id.slice(0, 8)}</td>
                    <td>{run.warehouse?.name || run.warehouseId}</td>
                    <td>{run.product?.name || run.productId}</td>
                    <td className="text-right">
                      {formatNumber(run.qtyOut)} {run.product?.unit || ''}
                    </td>
                    <td className="text-right">{formatNumber(run.materialCost)}</td>
                    <td className="text-right">{formatNumber(run.totalCost)}</td>
                    <td className="text-right">{formatNumber(run.unitCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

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

              <div className="field">
                <label htmlFor="prodQty">Quantity made</label>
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
