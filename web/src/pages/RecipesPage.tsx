import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { productsApi, recipesApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber, StatusBadge } from '../components/StatusBadge';
import type { Product, Recipe, RecipeKind } from '../types/api';

interface DraftLine {
  source: 'MATERIAL' | 'SUB_RECIPE';
  refId: string;
  qty: string;
}

export function RecipesPage() {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | RecipeKind>('ALL');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [kind, setKind] = useState<RecipeKind>('PRODUCT');
  const [productId, setProductId] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [batchQty, setBatchQty] = useState('1');
  const [otherCost, setOtherCost] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ source: 'MATERIAL', refId: '', qty: '' }]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [recipeRows, productRows] = await Promise.all([
        recipesApi.list({ includeInactive: true }),
        productsApi.list(false),
      ]);
      setRecipes(recipeRows);
      setProducts(productRows);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load recipes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const materials = useMemo(() => products.filter((p) => p.kind === 'MATERIAL'), [products]);
  const finishedProducts = useMemo(() => products.filter((p) => p.kind === 'PRODUCT'), [products]);
  const subRecipes = useMemo(() => recipes.filter((r) => r.kind === 'SUB_RECIPE' && r.isActive !== false), [recipes]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recipes.filter((r) => {
      if (kindFilter !== 'ALL' && r.kind !== kindFilter) return false;
      if (!q) return true;
      const rName = (r.name || r.product?.name || '').toLowerCase();
      const sku = (r.product?.sku || '').toLowerCase();
      return rName.includes(q) || sku.includes(q);
    });
  }, [recipes, kindFilter, search]);

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function addLine() {
    setLines((prev) => [...prev, { source: 'MATERIAL', refId: '', qty: '' }]);
  }

  function removeLine(index: number) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError('');
    const validLines = lines
      .filter((l) => l.refId && Number(l.qty) > 0)
      .map((l) =>
        l.source === 'MATERIAL'
          ? { materialId: l.refId, qty: Number(l.qty) }
          : { componentId: l.refId, qty: Number(l.qty) },
      );

    if (validLines.length === 0) {
      setError('Add at least one ingredient or sub-recipe line with a positive quantity.');
      return;
    }

    setSaving(true);
    try {
      await recipesApi.create({
        kind,
        productId: kind === 'PRODUCT' && productId ? productId : undefined,
        name: name.trim() || undefined,
        unit: unit.trim() || undefined,
        batchQty: Number(batchQty),
        otherCost: otherCost ? Number(otherCost) : 0,
        notes: notes.trim() || undefined,
        lines: validLines,
      });
      setOpen(false);
      setProductId('');
      setName('');
      setBatchQty('1');
      setOtherCost('0');
      setNotes('');
      setLines([{ source: 'MATERIAL', refId: '', qty: '' }]);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create recipe.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(recipe: Recipe) {
    setTogglingId(recipe.id);
    setError('');
    try {
      await recipesApi.update(recipe.id, { isActive: recipe.isActive === false });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update recipe status.');
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Recipes</h1>
          <p className="page-subtitle">
            Bills of materials and sub-recipes backed by <span className="mono">/api/recipes</span>.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
            <Plus size={15} />
            <span>New recipe</span>
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-danger">{error}</div> : null}

      <div className="card">
        <div className="card-header">
          <div className="toolbar">
            <input
              className="input search-input"
              placeholder="Search recipe or product..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="select"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'ALL' | RecipeKind)}
            >
              <option value="ALL">All types</option>
              <option value="PRODUCT">Product recipes</option>
              <option value="SUB_RECIPE">Sub-recipes</option>
            </select>
          </div>
          <span className="muted">{filtered.length} shown</span>
        </div>

        <div className="table-wrap">
          {filtered.length === 0 ? (
            <div className="empty-state">{loading ? 'Loading recipes...' : 'No recipes yet.'}</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name / Product</th>
                  <th>Type</th>
                  <th className="text-right">Batch yield</th>
                  <th className="text-right">Material cost</th>
                  <th className="text-right">Other cost</th>
                  <th className="text-right">Unit cost</th>
                  <th>Status</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div>{r.name || r.product?.name || r.id}</div>
                      {r.product?.sku ? <div className="mono muted">{r.product.sku}</div> : null}
                    </td>
                    <td>
                      <StatusBadge status={r.kind} />
                    </td>
                    <td className="text-right">
                      {formatNumber(r.batchQty)} {r.unit || r.product?.unit || ''}
                    </td>
                    <td className="text-right">{formatNumber(r.cost?.materialCost)}</td>
                    <td className="text-right">{formatNumber(r.cost?.otherCost ?? r.otherCost)}</td>
                    <td className="text-right">{formatNumber(r.cost?.unitCost)}</td>
                    <td>
                      <StatusBadge status={r.isActive === false ? 'INACTIVE' : 'ACTIVE'} />
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={togglingId === r.id}
                        onClick={() => void toggleActive(r)}
                      >
                        {r.isActive === false ? 'Enable' : 'Disable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {open ? (
        <Modal title="New recipe" onClose={() => setOpen(false)}>
          <form className="auth-form" onSubmit={handleCreate}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="recipeKind">Recipe type</label>
                <select
                  id="recipeKind"
                  className="select"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as RecipeKind)}
                >
                  <option value="PRODUCT">Product recipe</option>
                  <option value="SUB_RECIPE">Sub-recipe (e.g. batter, icing)</option>
                </select>
              </div>

              {kind === 'PRODUCT' ? (
                <div className="field">
                  <label htmlFor="recipeProduct">Finished product</label>
                  <select
                    id="recipeProduct"
                    className="select"
                    required
                    value={productId}
                    onChange={(e) => setProductId(e.target.value)}
                  >
                    <option value="">Select product...</option>
                    {finishedProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="recipeName">Sub-recipe name</label>
                  <input
                    id="recipeName"
                    className="input"
                    required
                    placeholder="e.g. Chocolate Sponge Batter"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              )}

              <div className="field">
                <label htmlFor="recipeBatch">Batch yield</label>
                <input
                  id="recipeBatch"
                  className="input"
                  type="number"
                  step="any"
                  min="0.000001"
                  required
                  value={batchQty}
                  onChange={(e) => setBatchQty(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="recipeUnit">Yield unit</label>
                <input
                  id="recipeUnit"
                  className="input"
                  placeholder="pcs, kg, L"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="recipeOtherCost">Other cost / batch (gas, labour)</label>
                <input
                  id="recipeOtherCost"
                  className="input"
                  type="number"
                  step="any"
                  min="0"
                  value={otherCost}
                  onChange={(e) => setOtherCost(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <div className="section-bar">
                <label>Ingredients &amp; sub-recipes</label>
                <button type="button" className="btn btn-sm" onClick={addLine}>
                  <Plus size={14} />
                  <span>Add line</span>
                </button>
              </div>
              <div className="line-list">
                {lines.map((line, idx) => (
                  <div key={idx} className="line-row">
                    <select
                      className="select"
                      value={line.source}
                      onChange={(e) =>
                        updateLine(idx, {
                          source: e.target.value as 'MATERIAL' | 'SUB_RECIPE',
                          refId: '',
                        })
                      }
                    >
                      <option value="MATERIAL">Material</option>
                      <option value="SUB_RECIPE">Sub-recipe</option>
                    </select>
                    <select
                      className="select"
                      required
                      value={line.refId}
                      onChange={(e) => updateLine(idx, { refId: e.target.value })}
                    >
                      <option value="">
                        {line.source === 'MATERIAL' ? 'Select material...' : 'Select sub-recipe...'}
                      </option>
                      {line.source === 'MATERIAL'
                        ? materials.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.unit || 'unit'})
                            </option>
                          ))
                        : subRecipes.map((sr) => (
                            <option key={sr.id} value={sr.id}>
                              {sr.name || sr.id} ({sr.unit || 'unit'})
                            </option>
                          ))}
                    </select>
                    <input
                      className="input"
                      type="number"
                      step="any"
                      min="0.000001"
                      required
                      placeholder="Qty"
                      value={line.qty}
                      onChange={(e) => updateLine(idx, { qty: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label="Remove line"
                      disabled={lines.length <= 1}
                      onClick={() => removeLine(idx)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="field">
              <label htmlFor="recipeNotes">Notes (optional)</label>
              <textarea
                id="recipeNotes"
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
                {saving ? 'Saving...' : 'Create recipe'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
