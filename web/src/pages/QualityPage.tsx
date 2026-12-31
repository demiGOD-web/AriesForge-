import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, ShieldCheck, Thermometer, Wrench, Scale } from 'lucide-react';
import { ApiError } from '../api/client';
import { inventoryApi, productsApi, qualityApi } from '../api/endpoints';
import { Modal } from '../components/Modal';
import { formatDate, formatNumber, StatusBadge } from '../components/StatusBadge';
import type {
  CcpLimitType,
  CcpPoint,
  ColdUnit,
  ColdUnitKind,
  InstrumentKind,
  Product,
  ProductSpec,
  QualityFrequency,
  QualityInstrument,
  ToleranceType,
  Warehouse,
} from '../types/api';

type TabKey = 'ccp' | 'cold' | 'instruments' | 'specs';

const FREQUENCIES: QualityFrequency[] = [
  'PER_BATCH',
  'PER_SHIFT',
  'HOURLY',
  'DAILY',
  'PER_DELIVERY',
  'WEEKLY',
  'MONTHLY',
];
const LIMIT_TYPES: CcpLimitType[] = ['TEMPERATURE', 'TIME', 'PH', 'AW', 'METAL', 'OTHER'];
const COLD_KINDS: ColdUnitKind[] = [
  'CHILLER',
  'FREEZER',
  'BLAST_CHILLER',
  'PROOFING_CABINET',
  'DISPLAY_CASE',
  'DELIVERY_VEHICLE',
  'DRY_STORE',
];
const INSTRUMENT_KINDS: InstrumentKind[] = [
  'SCALE',
  'THERMOMETER',
  'PROBE_THERMOMETER',
  'OVEN_THERMOMETER',
  'PH_METER',
  'MOISTURE_METER',
];

export function QualityPage() {
  const [tab, setTab] = useState<TabKey>('ccp');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [ccpPoints, setCcpPoints] = useState<CcpPoint[]>([]);
  const [coldUnits, setColdUnits] = useState<ColdUnit[]>([]);
  const [instruments, setInstruments] = useState<QualityInstrument[]>([]);
  const [specs, setSpecs] = useState<ProductSpec[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  const [modal, setModal] = useState<
    | null
    | 'new-ccp'
    | 'log-ccp'
    | 'new-cold'
    | 'log-cold'
    | 'new-instrument'
    | 'calibrate'
    | 'new-spec'
  >(null);
  const [saving, setSaving] = useState(false);

  // Selected target for quick actions
  const [selectedCcp, setSelectedCcp] = useState<CcpPoint | null>(null);
  const [selectedCold, setSelectedCold] = useState<ColdUnit | null>(null);
  const [selectedInst, setSelectedInst] = useState<QualityInstrument | null>(null);

  // CCP forms
  const [ccpName, setCcpName] = useState('');
  const [ccpHazard, setCcpHazard] = useState('');
  const [ccpLimitType, setCcpLimitType] = useState<CcpLimitType>('TEMPERATURE');
  const [ccpMin, setCcpMin] = useState('');
  const [ccpMax, setCcpMax] = useState('');
  const [ccpUnit, setCcpUnit] = useState('°C');
  const [ccpFreq, setCcpFreq] = useState<QualityFrequency>('PER_BATCH');
  const [ccpWh, setCcpWh] = useState('');
  const [checkVal, setCheckVal] = useState('');
  const [checkBatch, setCheckBatch] = useState('');
  const [checkAction, setCheckAction] = useState('');

  // Cold unit forms
  const [coldName, setColdName] = useState('');
  const [coldKind, setColdKind] = useState<ColdUnitKind>('CHILLER');
  const [coldMin, setColdMin] = useState('0');
  const [coldMax, setColdMax] = useState('5');
  const [coldFreq, setColdFreq] = useState<QualityFrequency>('DAILY');
  const [coldWh, setColdWh] = useState('');
  const [tempVal, setTempVal] = useState('');
  const [tempAction, setTempAction] = useState('');

  // Instrument forms
  const [instName, setInstName] = useState('');
  const [instKind, setInstKind] = useState<InstrumentKind>('PROBE_THERMOMETER');
  const [instSerial, setInstSerial] = useState('');
  const [instInterval, setInstInterval] = useState('90');
  const [instWh, setInstWh] = useState('');
  const [calResult, setCalResult] = useState<'PASS' | 'FAIL'>('PASS');
  const [calCert, setCalCert] = useState('');
  const [calNotes, setCalNotes] = useState('');

  // Spec form
  const [specProductId, setSpecProductId] = useState('');
  const [specWeight, setSpecWeight] = useState('500');
  const [specUnit, setSpecUnit] = useState('g');
  const [specTolType, setSpecTolType] = useState<ToleranceType>('ABS');
  const [specTolVal, setSpecTolVal] = useState('10');
  const [specSample, setSpecSample] = useState('5');
  const [specAccept, setSpecAccept] = useState('0');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [c, u, i, s, w, p] = await Promise.all([
        qualityApi.listCcpPoints(),
        qualityApi.listColdUnits(),
        qualityApi.listInstruments(),
        qualityApi.listSpecs(),
        inventoryApi.listWarehouses(false),
        productsApi.list(false),
      ]);
      setCcpPoints(c);
      setColdUnits(u);
      setInstruments(i);
      setSpecs(s);
      setWarehouses(w);
      setProducts(p.filter((x) => x.kind === 'PRODUCT'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load quality records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function flash(msg: string) {
    setNotice(msg);
    setError('');
  }

  async function submitNewCcp(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await qualityApi.createCcpPoint({
        name: ccpName.trim(),
        hazard: ccpHazard.trim() || undefined,
        limitType: ccpLimitType,
        limitMin: ccpMin !== '' ? Number(ccpMin) : undefined,
        limitMax: ccpMax !== '' ? Number(ccpMax) : undefined,
        limitUnit: ccpUnit.trim() || undefined,
        frequency: ccpFreq,
        warehouseId: ccpWh || undefined,
      });
      setModal(null);
      setCcpName('');
      setCcpHazard('');
      flash('CCP point created.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create CCP point.');
    } finally {
      setSaving(false);
    }
  }

  async function submitCcpCheck(e: FormEvent) {
    e.preventDefault();
    if (!selectedCcp) return;
    setSaving(true);
    setError('');
    try {
      await qualityApi.recordCcpCheck(selectedCcp.id, {
        value: Number(checkVal),
        batchRef: checkBatch.trim() || undefined,
        correctiveAction: checkAction.trim() || undefined,
      });
      setModal(null);
      setCheckVal('');
      setCheckBatch('');
      setCheckAction('');
      flash(`CCP check recorded for ${selectedCcp.name}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record CCP check.');
    } finally {
      setSaving(false);
    }
  }

  async function submitNewCold(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await qualityApi.createColdUnit({
        name: coldName.trim(),
        kind: coldKind,
        minC: coldMin !== '' ? Number(coldMin) : undefined,
        maxC: coldMax !== '' ? Number(coldMax) : undefined,
        frequency: coldFreq,
        warehouseId: coldWh || undefined,
      });
      setModal(null);
      setColdName('');
      flash('Cold unit created.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create cold unit.');
    } finally {
      setSaving(false);
    }
  }

  async function submitTempReading(e: FormEvent) {
    e.preventDefault();
    if (!selectedCold) return;
    setSaving(true);
    setError('');
    try {
      await qualityApi.recordTempReading(selectedCold.id, {
        tempC: Number(tempVal),
        action: tempAction.trim() || undefined,
      });
      setModal(null);
      setTempVal('');
      setTempAction('');
      flash(`Temperature logged for ${selectedCold.name}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not log temperature reading.');
    } finally {
      setSaving(false);
    }
  }

  async function submitNewInstrument(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await qualityApi.createInstrument({
        name: instName.trim(),
        kind: instKind,
        serialNo: instSerial.trim() || undefined,
        intervalDays: Number(instInterval),
        warehouseId: instWh || undefined,
      });
      setModal(null);
      setInstName('');
      setInstSerial('');
      flash('Instrument registered.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create instrument.');
    } finally {
      setSaving(false);
    }
  }

  async function submitCalibration(e: FormEvent) {
    e.preventDefault();
    if (!selectedInst) return;
    setSaving(true);
    setError('');
    try {
      await qualityApi.recordCalibration(selectedInst.id, {
        result: calResult,
        certificateRef: calCert.trim() || undefined,
        notes: calNotes.trim() || undefined,
      });
      setModal(null);
      setCalCert('');
      setCalNotes('');
      flash(`Calibration (${calResult}) saved for ${selectedInst.name}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record calibration.');
    } finally {
      setSaving(false);
    }
  }

  async function submitNewSpec(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await qualityApi.createSpec({
        productId: specProductId,
        declaredNetWeight: Number(specWeight),
        unit: specUnit.trim(),
        toleranceType: specTolType,
        toleranceValue: Number(specTolVal),
        sampleSize: Number(specSample),
        acceptNumber: Number(specAccept),
      });
      setModal(null);
      setSpecProductId('');
      flash('Product weight specification saved.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create product spec.');
    } finally {
      setSaving(false);
    }
  }

  const openNewForTab = () => {
    setNotice('');
    if (tab === 'ccp') setModal('new-ccp');
    else if (tab === 'cold') setModal('new-cold');
    else if (tab === 'instruments') setModal('new-instrument');
    else setModal('new-spec');
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Quality Control</h1>
          <p className="page-subtitle">
            HACCP CCPs, cold chain temperatures, calibration instruments, and product specs backed by{' '}
            <span className="mono">/api/quality</span>.
          </p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={openNewForTab}>
            <Plus size={15} />
            <span>
              {tab === 'ccp'
                ? 'New CCP'
                : tab === 'cold'
                  ? 'New cold unit'
                  : tab === 'instruments'
                    ? 'New instrument'
                    : 'New spec'}
            </span>
          </button>
        </div>
      </div>

      {error ? <div className="alert alert-danger">{error}</div> : null}
      {notice ? <div className="alert alert-ok">{notice}</div> : null}

      <div className="toolbar mb-16" role="tablist" aria-label="Quality sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ccp'}
          className={`btn ${tab === 'ccp' ? 'btn-primary' : ''}`}
          onClick={() => setTab('ccp')}
        >
          <ShieldCheck size={15} />
          <span>CCP Points ({ccpPoints.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'cold'}
          className={`btn ${tab === 'cold' ? 'btn-primary' : ''}`}
          onClick={() => setTab('cold')}
        >
          <Thermometer size={15} />
          <span>Cold Chain ({coldUnits.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'instruments'}
          className={`btn ${tab === 'instruments' ? 'btn-primary' : ''}`}
          onClick={() => setTab('instruments')}
        >
          <Wrench size={15} />
          <span>Instruments ({instruments.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'specs'}
          className={`btn ${tab === 'specs' ? 'btn-primary' : ''}`}
          onClick={() => setTab('specs')}
        >
          <Scale size={15} />
          <span>Product Specs ({specs.length})</span>
        </button>
      </div>

      {tab === 'ccp' ? (
        <div className="card">
          <div className="table-wrap">
            {ccpPoints.length === 0 ? (
              <div className="empty-state">{loading ? 'Loading CCP points...' : 'No CCP points registered yet.'}</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Limit type</th>
                    <th>Range</th>
                    <th>Frequency</th>
                    <th>Status</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {ccpPoints.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <div>{c.name}</div>
                        {c.hazard ? <div className="muted">{c.hazard}</div> : null}
                      </td>
                      <td>{c.limitType}</td>
                      <td className="mono">
                        {formatNumber(c.limitMin)} – {formatNumber(c.limitMax)} {c.limitUnit || ''}
                      </td>
                      <td>{c.frequency.replace(/_/g, ' ')}</td>
                      <td>
                        <StatusBadge status={c.isActive === false ? 'INACTIVE' : 'ACTIVE'} />
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setSelectedCcp(c);
                            setModal('log-ccp');
                          }}
                        >
                          Log check
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'cold' ? (
        <div className="card">
          <div className="table-wrap">
            {coldUnits.length === 0 ? (
              <div className="empty-state">{loading ? 'Loading cold units...' : 'No cold units registered yet.'}</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Target °C</th>
                    <th>Frequency</th>
                    <th>Status</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {coldUnits.map((u) => (
                    <tr key={u.id}>
                      <td>{u.name}</td>
                      <td>{u.kind.replace(/_/g, ' ')}</td>
                      <td className="mono">
                        {formatNumber(u.minC)}°C – {formatNumber(u.maxC)}°C
                      </td>
                      <td>{u.frequency.replace(/_/g, ' ')}</td>
                      <td>
                        <StatusBadge status={u.isActive === false ? 'INACTIVE' : 'ACTIVE'} />
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setSelectedCold(u);
                            setModal('log-cold');
                          }}
                        >
                          Log temp
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'instruments' ? (
        <div className="card">
          <div className="table-wrap">
            {instruments.length === 0 ? (
              <div className="empty-state">{loading ? 'Loading instruments...' : 'No instruments registered yet.'}</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Kind</th>
                    <th>Serial #</th>
                    <th className="text-right">Interval (days)</th>
                    <th>Next due</th>
                    <th>Status</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {instruments.map((inst) => (
                    <tr key={inst.id}>
                      <td>{inst.name}</td>
                      <td>{inst.kind.replace(/_/g, ' ')}</td>
                      <td className="mono">{inst.serialNo || '—'}</td>
                      <td className="text-right">{inst.intervalDays}</td>
                      <td>{formatDate(inst.nextDueAt)}</td>
                      <td>
                        <StatusBadge status={inst.status} />
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setSelectedInst(inst);
                            setModal('calibrate');
                          }}
                        >
                          Calibrate
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'specs' ? (
        <div className="card">
          <div className="table-wrap">
            {specs.length === 0 ? (
              <div className="empty-state">{loading ? 'Loading product specs...' : 'No product specifications yet.'}</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="text-right">Net weight</th>
                    <th>Tolerance</th>
                    <th className="text-right">Sample size</th>
                    <th className="text-right">Accept #</th>
                    <th>Effective</th>
                  </tr>
                </thead>
                <tbody>
                  {specs.map((s) => (
                    <tr key={s.id}>
                      <td>{s.product?.name || s.productId}</td>
                      <td className="text-right">
                        {formatNumber(s.declaredNetWeight)} {s.unit}
                      </td>
                      <td className="mono">
                        ±{formatNumber(s.toleranceValue)} {s.toleranceType === 'PCT' ? '%' : s.unit}
                      </td>
                      <td className="text-right">{s.sampleSize}</td>
                      <td className="text-right">{s.acceptNumber}</td>
                      <td>{formatDate(s.effectiveFrom)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : null}

      {/* ---- Modals ---- */}
      {modal === 'new-ccp' ? (
        <Modal title="New CCP point" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitNewCcp}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="ccpName">Name</label>
                <input id="ccpName" className="input" required value={ccpName} onChange={(e) => setCcpName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ccpType">Limit type</label>
                <select id="ccpType" className="select" value={ccpLimitType} onChange={(e) => setCcpLimitType(e.target.value as CcpLimitType)}>
                  {LIMIT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ccpMin">Min limit</label>
                <input id="ccpMin" className="input" type="number" step="any" value={ccpMin} onChange={(e) => setCcpMin(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ccpMax">Max limit</label>
                <input id="ccpMax" className="input" type="number" step="any" value={ccpMax} onChange={(e) => setCcpMax(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ccpUnit">Unit</label>
                <input id="ccpUnit" className="input" value={ccpUnit} onChange={(e) => setCcpUnit(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ccpFreq">Frequency</label>
                <select id="ccpFreq" className="select" value={ccpFreq} onChange={(e) => setCcpFreq(e.target.value as QualityFrequency)}>
                  {FREQUENCIES.map((f) => <option key={f} value={f}>{f.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ccpWh">Location (optional)</label>
                <select id="ccpWh" className="select" value={ccpWh} onChange={(e) => setCcpWh(e.target.value)}>
                  <option value="">All locations</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="ccpHazard">Hazard (optional)</label>
              <input id="ccpHazard" className="input" value={ccpHazard} onChange={(e) => setCcpHazard(e.target.value)} />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Create CCP'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'log-ccp' && selectedCcp ? (
        <Modal title={`Log check — ${selectedCcp.name}`} onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitCcpCheck}>
            <div className="field">
              <label htmlFor="checkVal">Reading value ({selectedCcp.limitUnit || selectedCcp.limitType})</label>
              <input id="checkVal" className="input" type="number" step="any" required value={checkVal} onChange={(e) => setCheckVal(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="checkBatch">Batch / run ref (optional)</label>
              <input id="checkBatch" className="input" value={checkBatch} onChange={(e) => setCheckBatch(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="checkAction">Corrective action (required if out of limit)</label>
              <textarea id="checkAction" className="textarea" rows={2} value={checkAction} onChange={(e) => setCheckAction(e.target.value)} />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Record check'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'new-cold' ? (
        <Modal title="New cold storage unit" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitNewCold}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="coldName">Unit name</label>
                <input id="coldName" className="input" required value={coldName} onChange={(e) => setColdName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="coldKind">Kind</label>
                <select id="coldKind" className="select" value={coldKind} onChange={(e) => setColdKind(e.target.value as ColdUnitKind)}>
                  {COLD_KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="coldMin">Min °C</label>
                <input id="coldMin" className="input" type="number" step="0.01" value={coldMin} onChange={(e) => setColdMin(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="coldMax">Max °C</label>
                <input id="coldMax" className="input" type="number" step="0.01" value={coldMax} onChange={(e) => setColdMax(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="coldFreq">Frequency</label>
                <select id="coldFreq" className="select" value={coldFreq} onChange={(e) => setColdFreq(e.target.value as QualityFrequency)}>
                  {FREQUENCIES.map((f) => <option key={f} value={f}>{f.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="coldWh">Location (optional)</label>
                <select id="coldWh" className="select" value={coldWh} onChange={(e) => setColdWh(e.target.value)}>
                  <option value="">All locations</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Create unit'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'log-cold' && selectedCold ? (
        <Modal title={`Log temperature — ${selectedCold.name}`} onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitTempReading}>
            <div className="field">
              <label htmlFor="tempVal">Temperature (°C)</label>
              <input id="tempVal" className="input" type="number" step="0.01" required value={tempVal} onChange={(e) => setTempVal(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="tempAction">Action taken (required if out of range)</label>
              <textarea id="tempAction" className="textarea" rows={2} value={tempAction} onChange={(e) => setTempAction(e.target.value)} />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Logging...' : 'Save reading'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'new-instrument' ? (
        <Modal title="New instrument" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitNewInstrument}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="instName">Name</label>
                <input id="instName" className="input" required value={instName} onChange={(e) => setInstName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="instKind">Kind</label>
                <select id="instKind" className="select" value={instKind} onChange={(e) => setInstKind(e.target.value as InstrumentKind)}>
                  {INSTRUMENT_KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="instSerial">Serial # (optional)</label>
                <input id="instSerial" className="input" value={instSerial} onChange={(e) => setInstSerial(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="instInterval">Calibration interval (days)</label>
                <input id="instInterval" className="input" type="number" min="1" max="3650" required value={instInterval} onChange={(e) => setInstInterval(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="instWh">Location (optional)</label>
                <select id="instWh" className="select" value={instWh} onChange={(e) => setInstWh(e.target.value)}>
                  <option value="">All locations</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Create instrument'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'calibrate' && selectedInst ? (
        <Modal title={`Record calibration — ${selectedInst.name}`} onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitCalibration}>
            <div className="field">
              <label htmlFor="calResult">Result</label>
              <select id="calResult" className="select" value={calResult} onChange={(e) => setCalResult(e.target.value as 'PASS' | 'FAIL')}>
                <option value="PASS">PASS</option>
                <option value="FAIL">FAIL</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="calCert">Certificate ref (optional)</label>
              <input id="calCert" className="input" value={calCert} onChange={(e) => setCalCert(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="calNotes">Notes (optional)</label>
              <textarea id="calNotes" className="textarea" rows={2} value={calNotes} onChange={(e) => setCalNotes(e.target.value)} />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Save calibration'}</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {modal === 'new-spec' ? (
        <Modal title="New product weight spec" onClose={() => setModal(null)}>
          <form className="auth-form" onSubmit={submitNewSpec}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="specProd">Product</label>
                <select id="specProd" className="select" required value={specProductId} onChange={(e) => setSpecProductId(e.target.value)}>
                  <option value="">Select product...</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="specWeight">Declared net weight</label>
                <input id="specWeight" className="input" type="number" step="any" min="0.000001" required value={specWeight} onChange={(e) => setSpecWeight(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="specUnit">Unit</label>
                <input id="specUnit" className="input" maxLength={8} required value={specUnit} onChange={(e) => setSpecUnit(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="specTolType">Tolerance type</label>
                <select id="specTolType" className="select" value={specTolType} onChange={(e) => setSpecTolType(e.target.value as ToleranceType)}>
                  <option value="ABS">Absolute (±)</option>
                  <option value="PCT">Percentage (%)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="specTolVal">Tolerance value</label>
                <input id="specTolVal" className="input" type="number" step="any" min="0" required value={specTolVal} onChange={(e) => setSpecTolVal(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="specSample">Sample size</label>
                <input id="specSample" className="input" type="number" min="1" max="1000" required value={specSample} onChange={(e) => setSpecSample(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="specAccept">Accept number</label>
                <input id="specAccept" className="input" type="number" min="0" max="1000" required value={specAccept} onChange={(e) => setSpecAccept(e.target.value)} />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Save spec'}</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
