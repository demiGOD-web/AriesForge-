import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Edit3, Plus, RefreshCw, Tags } from 'lucide-react';
import { ApiError } from '../api/client';
import { productsApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatNumber, StatusBadge } from '../components/StatusBadge';
import type { CreateProductInput, ItemKind, Product, ProductVariant } from '../types/api';

const blank = () => ({ name: '', sku: '', kind: 'MATERIAL' as ItemKind, unit: 'kg', category: '', description: '', barcode: '', shelfLifeDays: '', tracksLots: false, minLevel: '', reorderQty: '', costPrice: '', unitPrice: '' });
type Draft = ReturnType<typeof blank>;

export function ProductsPage() {
  const [items, setItems] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | ItemKind>('ALL');
  const [includeInactive, setIncludeInactive] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [draft, setDraft] = useState<Draft>(blank());
  const [variantProduct, setVariantProduct] = useState<Product | null>(null);
  const [variantDraft, setVariantDraft] = useState({ label: '', barcode: '', price: '', cost: '' });

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setItems(await productsApi.list(includeInactive)); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not load products.'); }
    finally { setLoading(false); }
  }, [includeInactive]);
  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((p) => (kindFilter === 'ALL' || p.kind === kindFilter) && (!q || [p.name, p.sku, p.category || '', p.barcode || ''].some((v) => v.toLowerCase().includes(q))));
  }, [items, search, kindFilter]);

  function startCreate() { setEditing(null); setDraft(blank()); setOpen(true); }
  function startEdit(p: Product) {
    setEditing(p); setDraft({ name: p.name, sku: p.sku, kind: p.kind, unit: p.unit || 'each', category: p.category || '', description: p.description || '', barcode: p.barcode || '', shelfLifeDays: p.shelfLifeDays == null ? '' : String(p.shelfLifeDays), tracksLots: !!p.tracksLots, minLevel: p.minLevel == null ? '' : String(p.minLevel), reorderQty: p.reorderQty == null ? '' : String(p.reorderQty), costPrice: p.costPrice == null ? '' : String(p.costPrice), unitPrice: p.unitPrice == null ? '' : String(p.unitPrice) }); setOpen(true);
  }
  function numberOrUndefined(v: string) { return v.trim() === '' ? undefined : Number(v); }
  async function save(e: FormEvent) {
    e.preventDefault(); setSaving(true); setError('');
    const common = { name: draft.name.trim(), sku: draft.sku.trim() || undefined, unit: draft.unit.trim() || undefined, category: draft.category.trim() || (editing ? '' : undefined), description: draft.description.trim() || (editing ? '' : undefined), barcode: draft.barcode.trim() || (editing ? '' : undefined), shelfLifeDays: numberOrUndefined(draft.shelfLifeDays), tracksLots: draft.tracksLots, minLevel: numberOrUndefined(draft.minLevel), reorderQty: numberOrUndefined(draft.reorderQty), costPrice: numberOrUndefined(draft.costPrice), unitPrice: numberOrUndefined(draft.unitPrice) };
    try {
      if (editing) await productsApi.update(editing.id, common);
      else await productsApi.create({ ...common, kind: draft.kind } as CreateProductInput);
      setOpen(false); await load();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not save item.'); }
    finally { setSaving(false); }
  }
  async function toggleActive(p: Product) {
    setError(''); try { await productsApi.update(p.id, { isActive: p.isActive === false }); await load(); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update item status.'); }
  }
  async function addVariant(e: FormEvent) {
    e.preventDefault(); if (!variantProduct) return; setSaving(true); setError('');
    try { await productsApi.addVariant(variantProduct.id, { label: variantDraft.label.trim(), barcode: variantDraft.barcode.trim() || undefined, price: numberOrUndefined(variantDraft.price), cost: numberOrUndefined(variantDraft.cost) }); setVariantDraft({ label: '', barcode: '', price: '', cost: '' }); await load(); const updated = await productsApi.list(includeInactive); setVariantProduct(updated.find((p) => p.id === variantProduct.id) || null); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not add size.'); }
    finally { setSaving(false); }
  }
  async function editVariant(p: Product, v: ProductVariant) {
    const price = window.prompt(`Price for ${v.label}`, String(v.price ?? '')); if (price === null) return;
    const cost = window.prompt(`Cost for ${v.label}`, String(v.cost ?? '')); if (cost === null) return;
    setError(''); try { await productsApi.updateVariant(p.id, v.id, { price: numberOrUndefined(price), cost: numberOrUndefined(cost) }); await load(); const updated = await productsApi.list(includeInactive); setVariantProduct(updated.find((x) => x.id === p.id) || null); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update size.'); }
  }
  async function toggleVariant(p: Product, v: ProductVariant) {
    setError(''); try { await productsApi.updateVariant(p.id, v.id, { isActive: v.isActive === false }); await load(); const updated = await productsApi.list(includeInactive); setVariantProduct(updated.find((x) => x.id === p.id) || null); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not update size.'); }
  }
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  return <div>
    <div className="page-header"><div><h1 className="page-title">Products &amp; Materials</h1><p className="page-subtitle">Manage item master data, pricing, lot tracking and product sizes.</p></div><div className="toolbar"><button className="btn" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/><span>Refresh</span></button><button className="btn btn-primary" onClick={startCreate}><Plus size={15}/><span>New item</span></button></div></div>
    {error ? <div className="alert alert-danger">{error}</div> : null}
    <div className="card"><div className="card-header"><div className="toolbar"><input className="input search-input" placeholder="Search name, SKU, category, barcode..." value={search} onChange={(e) => setSearch(e.target.value)}/><select className="select" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as 'ALL' | ItemKind)}><option value="ALL">All kinds</option><option value="MATERIAL">Materials</option><option value="PRODUCT">Products</option></select><label className="toolbar"><input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)}/> Include inactive</label></div><span className="muted">{filtered.length} items</span></div>
      <div className="table-wrap">{filtered.length === 0 ? <div className="empty-state">{loading ? 'Loading items...' : 'No items match your filter.'}</div> : <table className="data-table"><thead><tr><th>SKU</th><th>Name</th><th>Kind</th><th>Unit</th><th>Category</th><th className="text-right">Cost</th><th className="text-right">Price</th><th>Sizes</th><th>Status</th><th>Actions</th></tr></thead><tbody>{filtered.map((p) => <tr key={p.id}><td className="mono">{p.sku}</td><td><strong>{p.name}</strong>{p.tracksLots ? <div className="muted">Lot tracked</div> : null}</td><td><StatusBadge status={p.kind}/></td><td>{p.unit || '—'}</td><td>{p.category || '—'}</td><td className="text-right">{formatNumber(p.costPrice)}</td><td className="text-right">{formatNumber(p.unitPrice)}</td><td>{p.variants?.length || 0}</td><td><StatusBadge status={p.isActive === false ? 'INACTIVE' : 'ACTIVE'}/></td><td><div className="toolbar"><button className="btn btn-sm" title="Edit item" onClick={() => startEdit(p)}><Edit3 size={14}/> Edit</button>{p.kind === 'PRODUCT' ? <button className="btn btn-sm" onClick={() => setVariantProduct(p)}><Tags size={14}/> Sizes</button> : null}<button className="btn btn-sm" onClick={() => void toggleActive(p)}>{p.isActive === false ? 'Activate' : 'Deactivate'}</button></div></td></tr>)}</tbody></table>}</div>
    </div>
    {open ? <Modal title={editing ? `Edit ${editing.name}` : 'New product or material'} onClose={() => setOpen(false)}><form className="auth-form" onSubmit={save}><div className="form-grid">
      <div className="field"><label>Name</label><input className="input" required value={draft.name} onChange={(e) => set('name', e.target.value)}/></div>
      <div className="field"><label>SKU</label><input className="input" placeholder="Auto-assigned if blank" value={draft.sku} onChange={(e) => set('sku', e.target.value)} disabled={!!editing}/></div>
      <div className="field"><label>Kind</label><select className="select" value={draft.kind} disabled={!!editing} onChange={(e) => set('kind', e.target.value as ItemKind)}><option value="MATERIAL">Material</option><option value="PRODUCT">Finished product</option></select></div>
      <div className="field"><label>Unit</label><input className="input" value={draft.unit} onChange={(e) => set('unit', e.target.value)}/></div>
      <div className="field"><label>Category</label><input className="input" value={draft.category} onChange={(e) => set('category', e.target.value)}/></div>
      <div className="field"><label>Barcode</label><input className="input" value={draft.barcode} onChange={(e) => set('barcode', e.target.value)}/></div>
      <div className="field"><label>Cost price</label><input className="input" type="number" min="0" step="any" value={draft.costPrice} onChange={(e) => set('costPrice', e.target.value)}/></div>
      <div className="field"><label>Selling price</label><input className="input" type="number" min="0" step="any" value={draft.unitPrice} onChange={(e) => set('unitPrice', e.target.value)}/></div>
      <div className="field"><label>Minimum stock level</label><input className="input" type="number" min="0" step="any" value={draft.minLevel} onChange={(e) => set('minLevel', e.target.value)}/></div>
      <div className="field"><label>Reorder quantity</label><input className="input" type="number" min="0" step="any" value={draft.reorderQty} onChange={(e) => set('reorderQty', e.target.value)}/></div>
      <div className="field"><label>Shelf life (days)</label><input className="input" type="number" min="0" step="1" value={draft.shelfLifeDays} onChange={(e) => set('shelfLifeDays', e.target.value)}/></div>
      <div className="field"><label>Description</label><input className="input" value={draft.description} onChange={(e) => set('description', e.target.value)}/></div>
    </div><label className="toolbar"><input type="checkbox" checked={draft.tracksLots} onChange={(e) => set('tracksLots', e.target.checked)}/> Track batches and expiry dates</label>{editing && editing.tracksLots !== draft.tracksLots ? <p className="muted">The backend will reject changing lot tracking after stock history exists.</p> : null}<div className="modal-footer"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : editing ? 'Save changes' : 'Create item'}</button></div></form></Modal> : null}
    {variantProduct ? <Modal title={`Sizes — ${variantProduct.name}`} onClose={() => setVariantProduct(null)}><div className="table-wrap"><table className="data-table"><thead><tr><th>Size</th><th>Barcode</th><th>Cost</th><th>Price</th><th>Status</th><th/></tr></thead><tbody>{(variantProduct.variants || []).map((v) => <tr key={v.id}><td>{v.label}</td><td className="mono">{v.barcode || '—'}</td><td>{formatNumber(v.cost)}</td><td>{formatNumber(v.price)}</td><td><StatusBadge status={v.isActive === false ? 'INACTIVE' : 'ACTIVE'}/></td><td><button type="button" className="btn btn-sm" onClick={() => void editVariant(variantProduct, v)}>Edit price</button> <button className="btn btn-sm" onClick={() => void toggleVariant(variantProduct, v)}>{v.isActive === false ? 'Activate' : 'Deactivate'}</button></td></tr>)}</tbody></table></div><form className="auth-form" onSubmit={addVariant}><h3 className="card-title">Add size / variant</h3><div className="form-grid"><div className="field"><label>Label</label><input className="input" required placeholder="e.g. 8 inch" value={variantDraft.label} onChange={(e) => setVariantDraft((d) => ({ ...d, label: e.target.value }))}/></div><div className="field"><label>Barcode</label><input className="input" value={variantDraft.barcode} onChange={(e) => setVariantDraft((d) => ({ ...d, barcode: e.target.value }))}/></div><div className="field"><label>Cost</label><input className="input" type="number" min="0" step="any" value={variantDraft.cost} onChange={(e) => setVariantDraft((d) => ({ ...d, cost: e.target.value }))}/></div><div className="field"><label>Price</label><input className="input" type="number" min="0" step="any" value={variantDraft.price} onChange={(e) => setVariantDraft((d) => ({ ...d, price: e.target.value }))}/></div></div><div className="modal-footer"><button className="btn btn-primary" disabled={saving}>{saving ? 'Adding...' : 'Add size'}</button></div></form></Modal> : null}
  </div>;
}
