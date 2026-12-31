import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CalibrationDto, CcpCheckDto, CcpPointDto, ColdUnitDto, InstrumentDto, ProductSpecDto, RangeQueryDto, SpecQueryDto, TempReadingDto, UpdateCcpPointDto, UpdateColdUnitDto, UpdateInstrumentDto } from './dto/quality.dto';
import { DAY, Frequency, Limits, ccpStatus, evaluateSample, instrumentState, specLimits, unitStatus, withinLimits } from './quality-math';

const D = (n: number) => new Prisma.Decimal(String(n));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(String(v)));
const clean = (s?: string) => (s === undefined ? undefined : s.trim() || null);
const HOUR = 3_600_000;

/**
 * Quality and food safety: critical control points and their checks, the cold chain, instrument calibration, and product weight specifications.
 * The server decides pass or fail from the stored limits; the database repeats the decision, so a reading can never be recorded as a pass
 * outside its limit. A failure or excursion needs the action taken, and a failure is verified by a second person. Records are never edited or deleted.
 */
@Injectable()
export class QualityService {
  constructor(private readonly db: TenantPrismaService) {}

  private when(iso: string | undefined, what: string) {
    const at = iso ? new Date(iso) : new Date();
    if (at.getTime() > Date.now() + HOUR) throw new BadRequestException(`${what} cannot be dated in the future`);
    return at;
  }
  private async place(tx: any, tenantId: string, warehouseId?: string) {
    if (warehouseId && !(await tx.warehouse.findFirst({ where: { tenantId, id: warehouseId }, select: { id: true } }))) throw new BadRequestException('Location not found');
  }
  private limits(min: unknown, max: unknown): Limits {
    const l = { min: num(min), max: num(max) };
    if (l.min === null && l.max === null) throw new BadRequestException('Set at least one limit');
    if (l.min !== null && l.max !== null && l.min > l.max) throw new BadRequestException('The lower limit is above the upper limit');
    return l;
  }

  // ---------- critical control points ----------
  async createCcpPoint(p: TenantPrincipal, dto: CcpPointDto) {
    this.limits(dto.limitMin, dto.limitMax);
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      await this.place(tx, p.tenantId, dto.warehouseId);
      return tx.ccpPoint.create({ data: { tenantId: p.tenantId, name: dto.name.trim(), hazard: clean(dto.hazard) ?? null, limitType: dto.limitType as any, limitMin: dto.limitMin === undefined ? null : D(dto.limitMin), limitMax: dto.limitMax === undefined ? null : D(dto.limitMax), limitUnit: clean(dto.limitUnit) ?? null, frequency: dto.frequency as any, warehouseId: dto.warehouseId ?? null, monitorUserId: dto.monitorUserId ?? null, correctiveAction: clean(dto.correctiveAction) ?? null, createdBy: p.userId } });
    }, { action: 'CCP_POINT_CREATED', entityType: 'CcpPoint', entityId: (r) => r.id, metadata: (r) => ({ name: r.name }) });
  }
  async updateCcpPoint(p: TenantPrincipal, id: string, dto: UpdateCcpPointDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const cur = await tx.ccpPoint.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!cur) throw new NotFoundException('Control point not found');
      this.limits(dto.limitMin ?? cur.limitMin, dto.limitMax ?? cur.limitMax);
      await tx.ccpPoint.updateMany({ where: { tenantId: p.tenantId, id }, data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.hazard !== undefined ? { hazard: clean(dto.hazard) } : {}),
        ...(dto.limitMin !== undefined ? { limitMin: D(dto.limitMin) } : {}), ...(dto.limitMax !== undefined ? { limitMax: D(dto.limitMax) } : {}),
        ...(dto.limitUnit !== undefined ? { limitUnit: clean(dto.limitUnit) } : {}), ...(dto.frequency !== undefined ? { frequency: dto.frequency as any } : {}),
        ...(dto.monitorUserId !== undefined ? { monitorUserId: dto.monitorUserId } : {}), ...(dto.correctiveAction !== undefined ? { correctiveAction: clean(dto.correctiveAction) } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}) } });
      return tx.ccpPoint.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CCP_POINT_UPDATED', entityType: 'CcpPoint', entityId: (r) => r.id, metadata: () => ({ fields: Object.keys(dto) }) });
  }
  ccpPoints(tenantId: string, now = Date.now()) {
    return this.db.run(tenantId, async (tx) => {
      const points = await tx.ccpPoint.findMany({ where: { tenantId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 500 });
      const checks = await tx.ccpCheck.findMany({ where: { tenantId, checkedAt: { gte: new Date(now - 30 * DAY) } }, select: { ccpId: true, result: true, verifiedAt: true }, take: 20000 });
      return points.map((c) => ({ ...c, status: ccpStatus({ isActive: c.isActive, frequency: c.frequency as Frequency }, checks.filter((x) => x.ccpId === c.id) as any) }));
    });
  }
  ccpChecks(tenantId: string, id: string, q: RangeQueryDto = {}) {
    return this.db.run(tenantId, (tx) => tx.ccpCheck.findMany({ where: { tenantId, ccpId: id, ...(q.from || q.to ? { checkedAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}) }, orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100 }));
  }
  async recordCcpCheck(p: TenantPrincipal, ccpId: string, dto: CcpCheckDto) {
    const checkedAt = this.when(dto.checkedAt, 'A check');
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const c = await tx.ccpPoint.findFirst({ where: { tenantId: p.tenantId, id: ccpId } });
      if (!c) throw new NotFoundException('Control point not found');
      if (!c.isActive) throw new BadRequestException('This control point is retired');
      const ok = withinLimits(dto.value, { min: num(c.limitMin), max: num(c.limitMax) });
      if (!ok && !clean(dto.correctiveAction)) throw new BadRequestException('The reading is outside the critical limit: say what was done about it (correctiveAction)');
      return tx.ccpCheck.create({ data: { tenantId: p.tenantId, ccpId, checkedAt, value: D(dto.value), result: ok ? 'PASS' : 'FAIL', batchRef: clean(dto.batchRef) ?? null, checkedBy: p.userId, notes: clean(dto.notes) ?? null, correctiveAction: ok ? null : clean(dto.correctiveAction) ?? null } });
    }, { action: 'CCP_CHECK_RECORDED', entityType: 'CcpCheck', entityId: (r) => r.id, metadata: (r) => ({ ccpId: r.ccpId, result: r.result, value: String(r.value) }) });
  }
  async verifyCcpCheck(p: TenantPrincipal, id: string, note?: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const c = await tx.ccpCheck.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!c) throw new NotFoundException('Check not found');
      if (c.result !== 'FAIL') throw new BadRequestException('Only a failed check is verified');
      if (c.checkedBy === p.userId) throw new BadRequestException('A failure is verified by someone other than the person who recorded it');
      const done = await tx.ccpCheck.updateMany({ where: { tenantId: p.tenantId, id, verifiedAt: null }, data: { verifiedAt: new Date(), verifiedBy: p.userId, verifyNote: clean(note) ?? null } });
      if (done.count !== 1) throw new ConflictException('This failure is already verified');
      return tx.ccpCheck.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CCP_CHECK_VERIFIED', entityType: 'CcpCheck', entityId: (r) => r.id, metadata: (r) => ({ ccpId: r.ccpId }) });
  }

  // ---------- cold chain ----------
  async createColdUnit(p: TenantPrincipal, dto: ColdUnitDto) {
    this.limits(dto.minC, dto.maxC);
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      await this.place(tx, p.tenantId, dto.warehouseId);
      return tx.coldUnit.create({ data: { tenantId: p.tenantId, name: dto.name.trim(), kind: dto.kind as any, warehouseId: dto.warehouseId ?? null, minC: dto.minC === undefined ? null : D(dto.minC), maxC: dto.maxC === undefined ? null : D(dto.maxC), frequency: dto.frequency as any, createdBy: p.userId } });
    }, { action: 'COLD_UNIT_CREATED', entityType: 'ColdUnit', entityId: (r) => r.id, metadata: (r) => ({ name: r.name, kind: r.kind }) });
  }
  async updateColdUnit(p: TenantPrincipal, id: string, dto: UpdateColdUnitDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const cur = await tx.coldUnit.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!cur) throw new NotFoundException('Unit not found');
      this.limits(dto.minC ?? cur.minC, dto.maxC ?? cur.maxC);
      await tx.coldUnit.updateMany({ where: { tenantId: p.tenantId, id }, data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.minC !== undefined ? { minC: D(dto.minC) } : {}), ...(dto.maxC !== undefined ? { maxC: D(dto.maxC) } : {}), ...(dto.frequency !== undefined ? { frequency: dto.frequency as any } : {}), ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}) } });
      return tx.coldUnit.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'COLD_UNIT_UPDATED', entityType: 'ColdUnit', entityId: (r) => r.id, metadata: () => ({ fields: Object.keys(dto) }) });
  }
  coldUnits(tenantId: string, now = Date.now()) {
    return this.db.run(tenantId, async (tx) => {
      const units = await tx.coldUnit.findMany({ where: { tenantId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 500 });
      const out = [];
      for (const u of units) {
        const last = await tx.tempLog.findFirst({ where: { tenantId, unitId: u.id }, orderBy: [{ loggedAt: 'desc' }, { id: 'desc' }] });
        out.push({ ...u, last, status: u.isActive ? unitStatus(u.frequency as Frequency, last as any, now) : { key: 'retired', lastAt: last?.loggedAt ?? null } });
      }
      return out;
    });
  }
  unitLogs(tenantId: string, id: string, q: RangeQueryDto = {}) {
    return this.db.run(tenantId, (tx) => tx.tempLog.findMany({ where: { tenantId, unitId: id, ...(q.from || q.to ? { loggedAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}) }, orderBy: [{ loggedAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100 }));
  }
  async recordTempReading(p: TenantPrincipal, unitId: string, dto: TempReadingDto) {
    const loggedAt = this.when(dto.loggedAt, 'A reading');
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const u = await tx.coldUnit.findFirst({ where: { tenantId: p.tenantId, id: unitId } });
      if (!u) throw new NotFoundException('Unit not found');
      if (!u.isActive) throw new BadRequestException('This unit is not in use');
      const ok = withinLimits(dto.tempC, { min: num(u.minC), max: num(u.maxC) });
      if (!ok && !clean(dto.action)) throw new BadRequestException('The reading is outside the unit range: say what was done about it (action)');
      return tx.tempLog.create({ data: { tenantId: p.tenantId, unitId, loggedAt, tempC: D(dto.tempC), result: ok ? 'IN_RANGE' : 'EXCURSION', loggedBy: p.userId, action: ok ? null : clean(dto.action) ?? null } });
    }, { action: 'TEMP_READING_RECORDED', entityType: 'TempLog', entityId: (r) => r.id, metadata: (r) => ({ unitId: r.unitId, result: r.result, tempC: String(r.tempC) }) });
  }
  async resolveExcursion(p: TenantPrincipal, id: string, resolution: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const l = await tx.tempLog.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!l) throw new NotFoundException('Reading not found');
      if (l.result !== 'EXCURSION') throw new BadRequestException('Only an excursion is resolved');
      const done = await tx.tempLog.updateMany({ where: { tenantId: p.tenantId, id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedBy: p.userId, resolution: resolution.trim() } });
      if (done.count !== 1) throw new ConflictException('This excursion is already resolved');
      return tx.tempLog.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'TEMP_EXCURSION_RESOLVED', entityType: 'TempLog', entityId: (r) => r.id, metadata: (r) => ({ unitId: r.unitId }) });
  }

  // ---------- instruments ----------
  async createInstrument(p: TenantPrincipal, dto: InstrumentDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      await this.place(tx, p.tenantId, dto.warehouseId);
      return tx.instrument.create({ data: { tenantId: p.tenantId, name: dto.name.trim(), kind: dto.kind as any, serialNo: clean(dto.serialNo) ?? null, warehouseId: dto.warehouseId ?? null, intervalDays: dto.intervalDays, createdBy: p.userId } });
    }, { action: 'INSTRUMENT_CREATED', entityType: 'Instrument', entityId: (r) => r.id, metadata: (r) => ({ name: r.name, kind: r.kind }) });
  }
  async updateInstrument(p: TenantPrincipal, id: string, dto: UpdateInstrumentDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const cur = await tx.instrument.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!cur) throw new NotFoundException('Instrument not found');
      if (cur.status === 'RETIRED') throw new BadRequestException('A retired instrument stays retired');
      await tx.instrument.updateMany({ where: { tenantId: p.tenantId, id }, data: { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...(dto.serialNo !== undefined ? { serialNo: clean(dto.serialNo) } : {}), ...(dto.intervalDays !== undefined ? { intervalDays: dto.intervalDays } : {}), ...(dto.status !== undefined ? { status: dto.status as any } : {}) } });
      return tx.instrument.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'INSTRUMENT_UPDATED', entityType: 'Instrument', entityId: (r) => r.id, metadata: () => ({ fields: Object.keys(dto) }) });
  }
  instruments(tenantId: string, now = Date.now()) {
    return this.db.run(tenantId, async (tx) => {
      const list = await tx.instrument.findMany({ where: { tenantId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 500 });
      const out = [];
      for (const i of list) {
        const pass = await tx.calibration.findFirst({ where: { tenantId, instrumentId: i.id, result: 'PASS' }, orderBy: [{ calibratedAt: 'desc' }, { id: 'desc' }], select: { calibratedAt: true } });
        out.push({ ...i, lastCalibratedAt: pass?.calibratedAt ?? null, state: instrumentState(i as any, pass?.calibratedAt ?? null, now) });
      }
      return out;
    });
  }
  calibrations(tenantId: string, id: string) {
    return this.db.run(tenantId, (tx) => tx.calibration.findMany({ where: { tenantId, instrumentId: id }, orderBy: [{ calibratedAt: 'desc' }, { id: 'desc' }], take: 100 }));
  }
  /** A failed calibration takes the instrument out of service; a pass puts an out-of-service one back. */
  async recordCalibration(p: TenantPrincipal, instrumentId: string, dto: CalibrationDto) {
    const calibratedAt = this.when(dto.calibratedAt, 'A calibration');
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const i = await tx.instrument.findFirst({ where: { tenantId: p.tenantId, id: instrumentId } });
      if (!i) throw new NotFoundException('Instrument not found');
      if (i.status === 'RETIRED') throw new BadRequestException('This instrument is retired');
      const row = await tx.calibration.create({ data: { tenantId: p.tenantId, instrumentId, calibratedAt, result: dto.result as any, certificateRef: clean(dto.certificateRef) ?? null, notes: clean(dto.notes) ?? null, calibratedBy: p.userId } });
      if (dto.result === 'FAIL') await tx.instrument.updateMany({ where: { tenantId: p.tenantId, id: instrumentId }, data: { status: 'OUT_OF_SERVICE' } });
      else if (i.status === 'OUT_OF_SERVICE') await tx.instrument.updateMany({ where: { tenantId: p.tenantId, id: instrumentId }, data: { status: 'ACTIVE' } });
      return row;
    }, { action: 'CALIBRATION_RECORDED', entityType: 'Calibration', entityId: (r) => r.id, metadata: (r) => ({ instrumentId: r.instrumentId, result: r.result }) });
  }

  // ---------- product weight specifications ----------
  async createProductSpec(p: TenantPrincipal, dto: ProductSpecDto) {
    if (dto.toleranceType === 'PCT' && dto.toleranceValue > 100) throw new BadRequestException('A percentage tolerance is at most 100');
    if (dto.acceptNumber > dto.sampleSize) throw new BadRequestException('The accept number cannot be above the sample size');
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      if (!(await tx.product.findFirst({ where: { tenantId: p.tenantId, id: dto.productId }, select: { id: true } }))) throw new BadRequestException('Item not found');
      if (dto.variantId && !(await tx.productVariant.findFirst({ where: { tenantId: p.tenantId, id: dto.variantId, productId: dto.productId }, select: { id: true } }))) throw new BadRequestException('Size not found for this item');
      return tx.productSpec.create({ data: { tenantId: p.tenantId, productId: dto.productId, variantId: dto.variantId ?? null, declaredNetWeight: D(dto.declaredNetWeight), unit: dto.unit.trim(), toleranceType: dto.toleranceType as any, toleranceValue: D(dto.toleranceValue), sampleSize: dto.sampleSize, acceptNumber: dto.acceptNumber, effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date(), createdBy: p.userId } });
    }, { action: 'PRODUCT_SPEC_CREATED', entityType: 'ProductSpec', entityId: (r) => r.id, metadata: (r) => ({ productId: r.productId, variantId: r.variantId }) });
  }
  specs(tenantId: string, productId?: string) {
    return this.db.run(tenantId, (tx) => tx.productSpec.findMany({ where: { tenantId, ...(productId ? { productId } : {}) }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }], take: 200 }));
  }
  private async currentSpec(tx: any, tenantId: string, productId: string, variantId: string | null | undefined, now: number) {
    return tx.productSpec.findFirst({ where: { tenantId, productId, variantId: variantId ?? null, effectiveFrom: { lte: new Date(now) } }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] });
  }
  /** The specification in force for an item (and size), with its limits. */
  currentSpecFor(tenantId: string, q: SpecQueryDto, now = Date.now()) {
    return this.db.run(tenantId, async (tx) => {
      const s = await this.currentSpec(tx, tenantId, q.productId, q.variantId, now);
      return s ? { spec: s, limits: specLimits(this.asSpec(s)) } : { spec: null, limits: null };
    });
  }
  /** Checks a sample of weights against the specification in force. */
  checkWeights(tenantId: string, q: SpecQueryDto, now = Date.now()) {
    const weights = (q.weights ?? '').split(',').map((x) => x.trim()).filter(Boolean).map(Number);
    if (!weights.length || weights.length > 200 || weights.some((w) => !Number.isFinite(w) || w < 0)) throw new BadRequestException('Send 1 to 200 weights, separated by commas');
    return this.db.run(tenantId, async (tx) => {
      const s = await this.currentSpec(tx, tenantId, q.productId, q.variantId, now);
      if (!s) throw new NotFoundException('There is no specification for this item');
      return { specId: s.id, ...evaluateSample(this.asSpec(s), weights) };
    });
  }
  private asSpec(s: any) { return { declaredNetWeight: Number(String(s.declaredNetWeight)), toleranceType: s.toleranceType, toleranceValue: Number(String(s.toleranceValue)), sampleSize: s.sampleSize, acceptNumber: s.acceptNumber, unit: s.unit }; }

  // ---------- what needs a person ----------
  attention(tenantId: string, now = Date.now()) {
    return this.db.run(tenantId, async (tx) => {
      const [failures, excursions] = await Promise.all([
        tx.ccpCheck.findMany({ where: { tenantId, result: 'FAIL', verifiedAt: null }, select: { id: true, ccpId: true, checkedAt: true, checkedBy: true }, orderBy: { checkedAt: 'asc' }, take: 200 }),
        tx.tempLog.findMany({ where: { tenantId, result: 'EXCURSION', resolvedAt: null }, select: { id: true, unitId: true, loggedAt: true, tempC: true }, orderBy: { loggedAt: 'asc' }, take: 200 }),
      ]);
      const [units, instruments] = await Promise.all([this.coldUnitsIn(tx, tenantId, now), this.instrumentsIn(tx, tenantId, now)]);
      return {
        unverifiedFailures: failures,
        openExcursions: excursions,
        overdueUnits: units.filter((u) => u.status.key === 'overdue' || u.status.key === 'none').map((u) => ({ id: u.id, name: u.name, status: u.status.key, lastAt: u.status.lastAt })),
        instrumentsNeedingCalibration: instruments.filter((i) => ['never', 'overdue', 'out-of-service'].includes(i.state.key)).map((i) => ({ id: i.id, name: i.name, state: i.state.key, dueAt: i.state.dueAt })),
      };
    });
  }
  private async coldUnitsIn(tx: any, tenantId: string, now: number) {
    const units = await tx.coldUnit.findMany({ where: { tenantId, isActive: true }, take: 500 });
    const out = [];
    for (const u of units) out.push({ id: u.id, name: u.name, status: unitStatus(u.frequency, await tx.tempLog.findFirst({ where: { tenantId, unitId: u.id }, orderBy: [{ loggedAt: 'desc' }, { id: 'desc' }] }), now) });
    return out;
  }
  private async instrumentsIn(tx: any, tenantId: string, now: number) {
    const list = await tx.instrument.findMany({ where: { tenantId, status: { not: 'RETIRED' } }, take: 500 });
    const out = [];
    for (const i of list) {
      const pass = await tx.calibration.findFirst({ where: { tenantId, instrumentId: i.id, result: 'PASS' }, orderBy: [{ calibratedAt: 'desc' }, { id: 'desc' }], select: { calibratedAt: true } });
      out.push({ id: i.id, name: i.name, state: instrumentState(i, pass?.calibratedAt ?? null, now) });
    }
    return out;
  }
}
