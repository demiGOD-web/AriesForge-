import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { AssignDto, CancelDto, DecideStopDto, DeliveryDto, DeliveryQueryDto, FuelDto, FuelQueryDto, RangeDto, RouteDto, UpdateRouteDto, UpdateVehicleDto, VehicleDto } from './dto/fleet.dto';
import { Fill, SOON_DAYS, dueState, fuelStats, mayDispatch, nextActions, normalisePlate, stopSuccess } from './fleet-math';

const D = (n: number) => new Prisma.Decimal(String(n));
const day = (s?: string) => (s ? new Date(s.slice(0, 10) + 'T00:00:00Z') : undefined);
const today = () => day(new Date().toISOString())!;
const isUnique = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === 'P2002';
const clean = (s?: string) => (s === undefined ? undefined : s.trim() || null);
const DRIVER = { id: true, employeeNumber: true, firstName: true, lastName: true } as const;
type Tx = any;

/**
 * Fleet and logistics: vehicles and their papers, usual routes, deliveries with proof of receipt at each stop, and fuel with approval.
 * The stock itself moves through stock transfers; a stop can point at its transfer. Nothing here is deleted.
 * The database repeats the important rules (no dispatch on expired papers, one live delivery per vehicle and driver, odometer never backwards).
 */
@Injectable()
export class FleetService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  private async vehicle(tx: Tx, tenantId: string, id: string) {
    const v = await tx.vehicle.findFirst({ where: { tenantId, id } });
    if (!v) throw new NotFoundException('Vehicle not found');
    return v;
  }
  private async place(tx: Tx, tenantId: string, id: string, what = 'Location') {
    const w = await tx.warehouse.findFirst({ where: { tenantId, id, isActive: true }, select: { id: true } });
    if (!w) throw new BadRequestException(`${what} not found or not in use`);
  }
  private async driver(tx: Tx, tenantId: string, id?: string) {
    if (id && !(await tx.employee.findFirst({ where: { tenantId, id, status: 'ACTIVE' }, select: { id: true } }))) throw new BadRequestException('The driver must be an active employee');
  }
  private async vehicleInUse(tx: Tx, tenantId: string, id?: string) {
    if (!id) return;
    const v = await this.vehicle(tx, tenantId, id);
    if (!v.isActive) throw new BadRequestException('That vehicle is not in use');
  }
  private vehicleView(v: any, out: Set<string>) {
    const now = new Date();
    return { ...v, service: dueState(v.serviceDueOn, now), insurance: dueState(v.insuranceExpiresOn, now), licence: dueState(v.licenceExpiresOn, now), onRoad: out.has(v.id) };
  }

  // ---- vehicles and drivers
  vehicles(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const [rows, live] = await Promise.all([tx.vehicle.findMany({ where: { tenantId }, orderBy: { code: 'asc' }, take: 500 }), tx.delivery.findMany({ where: { tenantId, status: 'OUT' }, select: { vehicleId: true } })]);
      const out = new Set<string>(live.map((d: any) => d.vehicleId).filter(Boolean));
      return rows.map((v: any) => this.vehicleView(v, out));
    });
  }
  drivers(tenantId: string) {
    return this.db.run(tenantId, (tx: Tx) => tx.employee.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { ...DRIVER, jobTitle: true }, orderBy: { firstName: 'asc' }, take: 500 }));
  }
  async createVehicle(p: TenantPrincipal, dto: VehicleDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const plate = normalisePlate(dto.plate);
      if (!plate) throw new BadRequestException('A vehicle needs a plate number');
      const code = (await this.numbers.issue(tx, p.tenantId, 'VEHICLE')).number;
      try {
        return await tx.vehicle.create({ data: { tenantId: p.tenantId, code, name: dto.name.trim(), plate, capacity: dto.capacity ?? null, serviceDueOn: day(dto.serviceDueOn) ?? null, insuranceExpiresOn: day(dto.insuranceExpiresOn) ?? null, licenceExpiresOn: day(dto.licenceExpiresOn) ?? null, createdBy: p.userId } });
      } catch (e) { if (isUnique(e)) throw new ConflictException('A vehicle with that plate already exists'); throw e; }
    }, { action: 'VEHICLE_CREATED', entityType: 'Vehicle', entityId: (r: any) => r.id });
  }
  async updateVehicle(p: TenantPrincipal, id: string, dto: UpdateVehicleDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.vehicle(tx, p.tenantId, id);
      const data: Record<string, unknown> = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      if (dto.plate !== undefined) { data.plate = normalisePlate(dto.plate); if (!data.plate) throw new BadRequestException('A vehicle needs a plate number'); }
      if (dto.capacity !== undefined) data.capacity = dto.capacity;
      for (const k of ['serviceDueOn', 'insuranceExpiresOn', 'licenceExpiresOn'] as const) if (dto[k] !== undefined) data[k] = day(dto[k]);
      if (dto.isActive !== undefined) data.isActive = dto.isActive;
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      if (dto.isActive === false && (await tx.delivery.findFirst({ where: { tenantId: p.tenantId, vehicleId: id, status: 'OUT' }, select: { id: true } }))) throw new UnprocessableEntityException('The vehicle is out on a delivery');
      try { return await tx.vehicle.update({ where: { id }, data }); }
      catch (e) { if (isUnique(e)) throw new ConflictException('A vehicle with that plate already exists'); throw e; }
    }, { action: 'VEHICLE_UPDATED', entityType: 'Vehicle', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }

  // ---- routes
  routes(tenantId: string) {
    return this.db.run(tenantId, (tx: Tx) => tx.route.findMany({ where: { tenantId }, include: { stops: { orderBy: { position: 'asc' } }, driver: { select: DRIVER } }, orderBy: { code: 'asc' }, take: 300 }));
  }
  private async checkStops(tx: Tx, tenantId: string, from: string, stops: string[]) {
    if (new Set(stops).size !== stops.length) throw new BadRequestException('A stop appears twice');
    if (stops.includes(from)) throw new BadRequestException('A route cannot stop where it starts');
    for (const s of stops) await this.place(tx, tenantId, s, 'A stop');
  }
  async createRoute(p: TenantPrincipal, dto: RouteDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      await this.place(tx, p.tenantId, dto.fromWarehouseId, 'The starting location');
      await this.checkStops(tx, p.tenantId, dto.fromWarehouseId, dto.stops);
      await this.vehicleInUse(tx, p.tenantId, dto.vehicleId); await this.driver(tx, p.tenantId, dto.driverId);
      const code = (await this.numbers.issue(tx, p.tenantId, 'ROUTE')).number;
      const route = await tx.route.create({ data: { tenantId: p.tenantId, code, name: dto.name.trim(), fromWarehouseId: dto.fromWarehouseId, vehicleId: dto.vehicleId ?? null, driverId: dto.driverId ?? null, createdBy: p.userId } });
      await tx.routeStop.createMany({ data: dto.stops.map((warehouseId, i) => ({ tenantId: p.tenantId, routeId: route.id, position: i + 1, warehouseId })) });
      return route;
    }, { action: 'ROUTE_CREATED', entityType: 'Route', entityId: (r: any) => r.id });
  }
  async updateRoute(p: TenantPrincipal, id: string, dto: UpdateRouteDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const r = await tx.route.findFirst({ where: { tenantId: p.tenantId, id } });
      if (!r) throw new NotFoundException('Route not found');
      const data: Record<string, unknown> = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      if (dto.vehicleId !== undefined) { await this.vehicleInUse(tx, p.tenantId, dto.vehicleId); data.vehicleId = dto.vehicleId; }
      if (dto.driverId !== undefined) { await this.driver(tx, p.tenantId, dto.driverId); data.driverId = dto.driverId; }
      if (dto.isActive !== undefined) data.isActive = dto.isActive;
      if (!Object.keys(data).length && !dto.stops) throw new BadRequestException('Nothing to change');
      if (dto.stops) {
        await this.checkStops(tx, p.tenantId, r.fromWarehouseId, dto.stops);
        await tx.routeStop.deleteMany({ where: { tenantId: p.tenantId, routeId: id } });
        await tx.routeStop.createMany({ data: dto.stops.map((warehouseId, i) => ({ tenantId: p.tenantId, routeId: id, position: i + 1, warehouseId })) });
      }
      return tx.route.update({ where: { id }, data: { ...data, updatedAt: new Date() } });
    }, { action: 'ROUTE_UPDATED', entityType: 'Route', entityId: (r: any) => r.id, metadata: () => ({ changedFields: Object.keys(dto) }) });
  }

  // ---- deliveries
  private include = { stops: { orderBy: { position: 'asc' as const } }, vehicle: { select: { id: true, code: true, name: true, plate: true } }, driver: { select: DRIVER } };
  private view(d: any) { return { ...d, actions: nextActions(d.status, !!d.vehicleId, !!d.driverId), stopSuccess: stopSuccess(d.stops ?? []) }; }
  deliveries(tenantId: string, q: DeliveryQueryDto) {
    return this.db.run(tenantId, async (tx: Tx) => (await tx.delivery.findMany({
      where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}), ...(q.from || q.to ? { date: { ...(q.from ? { gte: day(q.from) } : {}), ...(q.to ? { lte: day(q.to) } : {}) } } : {}) },
      include: this.include, orderBy: [{ date: 'desc' }, { no: 'desc' }], take: 300 })).map((d: any) => this.view(d)));
  }
  getDelivery(tenantId: string, id: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const d = await tx.delivery.findFirst({ where: { tenantId, id }, include: this.include });
      if (!d) throw new NotFoundException('Delivery not found');
      return this.view(d);
    });
  }
  private async whole(tx: Tx, tenantId: string, id: string) {
    const d = await tx.delivery.findFirst({ where: { tenantId, id }, include: this.include });
    if (!d) throw new NotFoundException('Delivery not found');
    return d;
  }
  async createDelivery(p: TenantPrincipal, dto: DeliveryDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      let from = dto.fromWarehouseId, vehicleId = dto.vehicleId, driverId = dto.driverId, stops = dto.stops;
      if (dto.routeId) {
        const r = await tx.route.findFirst({ where: { tenantId: p.tenantId, id: dto.routeId, isActive: true }, include: { stops: { orderBy: { position: 'asc' } } } });
        if (!r) throw new NotFoundException('Route not found or not in use');
        from = from ?? r.fromWarehouseId; vehicleId = vehicleId ?? r.vehicleId ?? undefined; driverId = driverId ?? r.driverId ?? undefined;
        stops = stops ?? r.stops.map((s: any) => ({ warehouseId: s.warehouseId }));
        if (from !== r.fromWarehouseId) throw new BadRequestException('The delivery must start where its route starts');
      }
      if (!from) throw new BadRequestException('Say where the delivery starts, or choose a route');
      if (!stops?.length) throw new BadRequestException('A delivery needs at least one stop');
      await this.place(tx, p.tenantId, from, 'The starting location');
      await this.checkStops(tx, p.tenantId, from, stops.map((s) => s.warehouseId));
      for (const s of stops) if (s.transferId) {
        const t = await tx.stockTransfer.findFirst({ where: { tenantId: p.tenantId, id: s.transferId } });
        if (!t) throw new BadRequestException('Stock transfer not found');
        if (t.fromWarehouseId !== from || t.toWarehouseId !== s.warehouseId) throw new BadRequestException('The stock transfer does not go from where the delivery starts to that stop');
        if (t.status === 'CANCELLED') throw new BadRequestException('That stock transfer was cancelled');
        if (await tx.deliveryStop.findFirst({ where: { tenantId: p.tenantId, transferId: s.transferId }, select: { id: true } })) throw new ConflictException('That stock transfer is already on a delivery');
      }
      await this.vehicleInUse(tx, p.tenantId, vehicleId); await this.driver(tx, p.tenantId, driverId);
      const no = (await this.numbers.issue(tx, p.tenantId, 'DELIVERY')).number;
      const d = await tx.delivery.create({ data: { tenantId: p.tenantId, no, routeId: dto.routeId ?? null, fromWarehouseId: from, vehicleId: vehicleId ?? null, driverId: driverId ?? null, date: day(dto.date) ?? today(), notes: clean(dto.notes) ?? null, createdBy: p.userId } });
      await tx.deliveryStop.createMany({ data: stops.map((s, i) => ({ tenantId: p.tenantId, deliveryId: d.id, position: i + 1, warehouseId: s.warehouseId, transferId: s.transferId ?? null })) });
      return this.view(await this.whole(tx, p.tenantId, d.id));
    }, { action: 'DELIVERY_CREATED', entityType: 'Delivery', entityId: (r: any) => r.id, metadata: (r: any) => ({ no: r.no, stops: r.stops.length }) });
  }
  async assignDelivery(p: TenantPrincipal, id: string, dto: AssignDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const d = await this.whole(tx, p.tenantId, id);
      if (!['PLANNED', 'READY'].includes(d.status)) throw new UnprocessableEntityException('Vehicle, driver and date are set before the delivery goes out');
      await this.vehicleInUse(tx, p.tenantId, dto.vehicleId); await this.driver(tx, p.tenantId, dto.driverId);
      const data: Record<string, unknown> = {};
      if (dto.vehicleId !== undefined) data.vehicleId = dto.vehicleId;
      if (dto.driverId !== undefined) data.driverId = dto.driverId;
      if (dto.date !== undefined) data.date = day(dto.date);
      if (!Object.keys(data).length) throw new BadRequestException('Nothing to change');
      const done = await tx.delivery.updateMany({ where: { tenantId: p.tenantId, id, status: { in: ['PLANNED', 'READY'] } }, data });
      if (done.count !== 1) throw new ConflictException('The delivery changed; reload and try again');
      return this.view(await this.whole(tx, p.tenantId, id));
    }, { action: 'DELIVERY_ASSIGNED', entityType: 'Delivery', entityId: (r: any) => r.id });
  }
  async markDeliveryReady(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const d = await this.whole(tx, p.tenantId, id);
      if (d.status !== 'PLANNED') throw new UnprocessableEntityException('Only a planned delivery can be marked ready');
      const done = await tx.delivery.updateMany({ where: { tenantId: p.tenantId, id, status: 'PLANNED' }, data: { status: 'READY', readyAt: new Date() } });
      if (done.count !== 1) throw new ConflictException('The delivery changed; reload and try again');
      return this.view(await this.whole(tx, p.tenantId, id));
    }, { action: 'DELIVERY_READY', entityType: 'Delivery', entityId: (r: any) => r.id });
  }
  async dispatchDelivery(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const d = await this.whole(tx, p.tenantId, id);
      if (!['PLANNED', 'READY'].includes(d.status)) throw new UnprocessableEntityException('Only a planned or ready delivery can go out');
      if (!d.vehicleId || !d.driverId) throw new UnprocessableEntityException('Choose a vehicle and a driver first');
      const v = await this.vehicle(tx, p.tenantId, d.vehicleId);
      const refusal = mayDispatch(v, new Date());
      if (refusal) throw new UnprocessableEntityException(refusal);
      for (const [field, id2, what] of [['vehicleId', d.vehicleId, 'vehicle'], ['driverId', d.driverId, 'driver']] as const) {
        if (await tx.delivery.findFirst({ where: { tenantId: p.tenantId, status: 'OUT', [field]: id2, NOT: { id } }, select: { id: true } })) throw new ConflictException(`The ${what} is already out on another delivery`);
      }
      const done = await tx.delivery.updateMany({ where: { tenantId: p.tenantId, id, status: { in: ['PLANNED', 'READY'] } }, data: { status: 'OUT', dispatchedAt: new Date() } });
      if (done.count !== 1) throw new ConflictException('The delivery changed; reload and try again');
      return this.view(await this.whole(tx, p.tenantId, id));
    }, { action: 'DELIVERY_DISPATCHED', entityType: 'Delivery', entityId: (r: any) => r.id });
  }
  async decideDeliveryStop(p: TenantPrincipal, id: string, stopId: string, dto: DecideStopDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const d = await this.whole(tx, p.tenantId, id);
      if (d.status !== 'OUT') throw new UnprocessableEntityException('Stops are decided while the delivery is out');
      const stop = d.stops.find((s: any) => s.id === stopId);
      if (!stop) throw new NotFoundException('Stop not found');
      const delivered = dto.outcome === 'DELIVERED';
      if (delivered && !dto.receivedByName?.trim()) throw new BadRequestException('Record who received the goods');
      if (!delivered && !dto.failedReason?.trim()) throw new BadRequestException('Say why the stop failed');
      if (delivered && dto.failedReason) throw new BadRequestException('A delivered stop has no failure reason');
      if (!delivered && dto.receivedByName) throw new BadRequestException('A failed stop has no receiver');
      const done = await tx.deliveryStop.updateMany({ where: { tenantId: p.tenantId, id: stopId, deliveryId: id, status: 'PENDING' }, data: { status: dto.outcome as any, decidedAt: new Date(), decidedBy: p.userId, receivedByName: delivered ? dto.receivedByName!.trim() : null, failedReason: delivered ? null : dto.failedReason!.trim() } });
      if (done.count !== 1) throw new ConflictException('That stop is already decided');
      const left = await tx.deliveryStop.count({ where: { tenantId: p.tenantId, deliveryId: id, status: 'PENDING' } });
      if (left === 0) await tx.delivery.updateMany({ where: { tenantId: p.tenantId, id, status: 'OUT' }, data: { status: 'COMPLETED', completedAt: new Date() } });
      return this.view(await this.whole(tx, p.tenantId, id));
    }, { action: 'DELIVERY_STOP_DECIDED', entityType: 'Delivery', entityId: (r: any) => r.id, metadata: (r: any) => ({ outcome: dto.outcome, stopId, status: r.status }) });
  }
  async cancelDelivery(p: TenantPrincipal, id: string, dto: CancelDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const d = await this.whole(tx, p.tenantId, id);
      if (!['PLANNED', 'READY', 'OUT'].includes(d.status)) throw new UnprocessableEntityException('A completed or cancelled delivery cannot be cancelled');
      if (d.stops.some((s: any) => s.status !== 'PENDING')) throw new UnprocessableEntityException('A delivery with decided stops cannot be cancelled');
      const done = await tx.delivery.updateMany({ where: { tenantId: p.tenantId, id, status: { in: ['PLANNED', 'READY', 'OUT'] } }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: dto.reason.trim() } });
      if (done.count !== 1) throw new ConflictException('The delivery changed; reload and try again');
      return this.view(await this.whole(tx, p.tenantId, id));
    }, { action: 'DELIVERY_CANCELLED', entityType: 'Delivery', entityId: (r: any) => r.id });
  }

  // ---- fuel
  fuelLogs(tenantId: string, q: FuelQueryDto) {
    return this.db.run(tenantId, (tx: Tx) => tx.fuelLog.findMany({
      where: { tenantId, ...(q.status ? { status: q.status } : {}), ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}), ...(q.from || q.to ? { loggedOn: { ...(q.from ? { gte: day(q.from) } : {}), ...(q.to ? { lte: day(q.to) } : {}) } } : {}) },
      orderBy: [{ loggedOn: 'desc' }, { createdAt: 'desc' }], take: 300 }));
  }
  async logFuel(p: TenantPrincipal, dto: FuelDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx: Tx) => {
      const v = await this.vehicle(tx, p.tenantId, dto.vehicleId);
      if (!v.isActive) throw new BadRequestException('That vehicle is not in use');
      const on = day(dto.loggedOn) ?? today();
      if (on.getTime() > today().getTime() + 86_400_000) throw new BadRequestException('A fuel purchase cannot be dated in the future');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fuel:${p.tenantId}:${v.id}`}))`;
      const before = await tx.fuelLog.findFirst({ where: { tenantId: p.tenantId, vehicleId: v.id, status: { not: 'REJECTED' }, loggedOn: { lt: on } }, orderBy: { odometer: 'desc' }, select: { odometer: true } });
      if (before && dto.odometer < before.odometer) throw new BadRequestException(`The odometer is lower than an earlier reading (${before.odometer} km)`);
      const after = await tx.fuelLog.findFirst({ where: { tenantId: p.tenantId, vehicleId: v.id, status: { not: 'REJECTED' }, loggedOn: { gt: on } }, orderBy: { odometer: 'asc' }, select: { odometer: true } });
      if (after && dto.odometer > after.odometer) throw new BadRequestException(`The odometer is higher than a later reading (${after.odometer} km)`);
      return tx.fuelLog.create({ data: { tenantId: p.tenantId, vehicleId: v.id, loggedOn: on, litres: D(dto.litres), cost: D(dto.cost), odometer: dto.odometer, paidWith: clean(dto.paidWith) ?? null, note: clean(dto.note) ?? null, enteredBy: p.userId } });
    }, { action: 'FUEL_LOGGED', entityType: 'FuelLog', entityId: (r: any) => r.id });
  }
  private async decideFuel(tx: Tx, p: TenantPrincipal, id: string, status: 'APPROVED' | 'REJECTED', reason?: string) {
    const f = await tx.fuelLog.findFirst({ where: { tenantId: p.tenantId, id } });
    if (!f) throw new NotFoundException('Fuel entry not found');
    if (f.enteredBy === p.userId) throw new BadRequestException('Someone else decides on a fuel entry');
    const done = await tx.fuelLog.updateMany({ where: { tenantId: p.tenantId, id, status: 'PENDING' }, data: { status, decidedBy: p.userId, decidedAt: new Date(), rejectReason: status === 'REJECTED' ? reason!.trim() : null } });
    if (done.count !== 1) throw new ConflictException('That fuel entry is already decided');
    return tx.fuelLog.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
  }
  async approveFuelEntry(p: TenantPrincipal, id: string) {
    return this.db.runAudited(p.tenantId, p.userId, (tx: Tx) => this.decideFuel(tx, p, id, 'APPROVED'), { action: 'FUEL_APPROVED', entityType: 'FuelLog', entityId: (r: any) => r.id });
  }
  async rejectFuelEntry(p: TenantPrincipal, id: string, reason: string) {
    return this.db.runAudited(p.tenantId, p.userId, (tx: Tx) => this.decideFuel(tx, p, id, 'REJECTED', reason), { action: 'FUEL_REJECTED', entityType: 'FuelLog', entityId: (r: any) => r.id });
  }

  // ---- reports
  attention(tenantId: string) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const now = new Date();
      const vehicles = await tx.vehicle.findMany({ where: { tenantId, isActive: true }, take: 500 });
      const papers: Array<{ vehicleId: string; name: string; plate: string; paper: string; state: string; days: number | null }> = [];
      for (const v of vehicles) for (const [paper, on] of [['service', v.serviceDueOn], ['insurance', v.insuranceExpiresOn], ['licence', v.licenceExpiresOn]] as const) {
        const s = dueState(on, now);
        if (s.key === 'none') papers.push({ vehicleId: v.id, name: v.name, plate: v.plate, paper, state: 'not recorded', days: null });
        else if (s.key !== 'ok') papers.push({ vehicleId: v.id, name: v.name, plate: v.plate, paper, state: s.key, days: s.days });
      }
      const [pendingFuel, out, ready] = await Promise.all([
        tx.fuelLog.count({ where: { tenantId, status: 'PENDING' } }),
        tx.delivery.findMany({ where: { tenantId, status: 'OUT' }, select: { id: true, no: true, vehicleId: true, dispatchedAt: true }, take: 200 }),
        tx.delivery.count({ where: { tenantId, status: 'READY' } })]);
      return { papersDueWithin: SOON_DAYS, papers, fuelAwaitingApproval: pendingFuel, deliveriesOut: out, deliveriesReady: ready };
    });
  }
  costs(tenantId: string, q: RangeDto) {
    return this.db.run(tenantId, async (tx: Tx) => {
      const to = day(q.to) ?? today(), from = day(q.from) ?? new Date(to.getTime() - 29 * 86_400_000);
      const [vehicles, logs, deliveries] = await Promise.all([
        tx.vehicle.findMany({ where: { tenantId }, orderBy: { code: 'asc' }, take: 500 }),
        tx.fuelLog.findMany({ where: { tenantId, status: 'APPROVED', loggedOn: { gte: from, lte: to } }, take: 20000 }),
        tx.delivery.findMany({ where: { tenantId, status: { in: ['OUT', 'COMPLETED'] }, date: { gte: from, lte: to } }, include: { stops: { select: { status: true } } }, take: 20000 })]);
      const per = vehicles.map((v: any) => {
        const fills: Fill[] = logs.filter((l: any) => l.vehicleId === v.id).map((l: any) => ({ loggedOn: l.loggedOn, litres: Number(String(l.litres)), cost: Number(String(l.cost)), odometer: l.odometer }));
        const dels = deliveries.filter((d: any) => d.vehicleId === v.id);
        return { vehicleId: v.id, code: v.code, name: v.name, plate: v.plate, ...fuelStats(fills), deliveries: dels.length, ...stopSuccess(dels.flatMap((d: any) => d.stops)) };
      }).filter((r: any) => r.fills || r.deliveries);
      const fuelCost = per.reduce((s: number, r: any) => s + r.cost, 0);
      const done = deliveries.filter((d: any) => d.status === 'COMPLETED').length;
      return { from, to, fuelCost: Math.round(fuelCost * 100) / 100, deliveries: deliveries.length, completed: done, fuelCostPerDelivery: deliveries.length ? Math.round((fuelCost / deliveries.length) * 100) / 100 : null, vehicles: per, note: 'Only approved fuel entries count. Amounts are in the company base currency.' };
    });
  }
}
