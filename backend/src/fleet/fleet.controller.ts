import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AssignDto, CancelDto, DecideStopDto, DeliveryDto, DeliveryQueryDto, FuelDto, FuelQueryDto, RangeDto, RejectFuelDto, RouteDto, UpdateRouteDto, UpdateVehicleDto, VehicleDto } from './dto/fleet.dto';
import { PostingService } from '../accounting/posting.service';
import { FleetService } from './fleet.service';

/**
 * Owners, admins and managers set up vehicles and routes and send loads out; everyone signed in can see deliveries, mark a load ready,
 * record who received a stop (the driver does this) and enter fuel. Fuel is approved or rejected by someone else: an owner, admin, manager or accountant.
 */
const SETUP: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
const REVIEW: UserRole[] = [...SETUP, UserRole.ACCOUNTANT];
/** Who may put something into the books; the same people as for other postings. */
const BOOKS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];
const ALL: UserRole[] = [...REVIEW, UserRole.STAFF];

@Controller('fleet') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class FleetController {
  constructor(private readonly fleet: FleetService, private readonly postings: PostingService) {}
  @Get('attention') @Roles(...REVIEW) attention(@CurrentPrincipal() p: TenantPrincipal) { return this.fleet.attention(p.tenantId); }
  @Get('costs') @Roles(...REVIEW) costs(@CurrentPrincipal() p: TenantPrincipal, @Query() q: RangeDto) { return this.fleet.costs(p.tenantId, q); }

  @Get('vehicles') @Roles(...ALL) vehicles(@CurrentPrincipal() p: TenantPrincipal) { return this.fleet.vehicles(p.tenantId); }
  @Post('vehicles') @Roles(...SETUP) createVehicle(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: VehicleDto) { return this.fleet.createVehicle(p, dto); }
  @Patch('vehicles/:id') @Roles(...SETUP) updateVehicle(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateVehicleDto) { return this.fleet.updateVehicle(p, id, dto); }
  @Get('drivers') @Roles(...ALL) drivers(@CurrentPrincipal() p: TenantPrincipal) { return this.fleet.drivers(p.tenantId); }

  @Get('routes') @Roles(...ALL) routes(@CurrentPrincipal() p: TenantPrincipal) { return this.fleet.routes(p.tenantId); }
  @Post('routes') @Roles(...SETUP) createRoute(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: RouteDto) { return this.fleet.createRoute(p, dto); }
  @Patch('routes/:id') @Roles(...SETUP) updateRoute(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateRouteDto) { return this.fleet.updateRoute(p, id, dto); }

  @Get('deliveries') @Roles(...ALL) deliveries(@CurrentPrincipal() p: TenantPrincipal, @Query() q: DeliveryQueryDto) { return this.fleet.deliveries(p.tenantId, q); }
  @Post('deliveries') @Roles(...SETUP) createDelivery(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: DeliveryDto) { return this.fleet.createDelivery(p, dto); }
  @Get('deliveries/:id') @Roles(...ALL) delivery(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.fleet.getDelivery(p.tenantId, id); }
  @Patch('deliveries/:id') @Roles(...SETUP) assign(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: AssignDto) { return this.fleet.assignDelivery(p, id, dto); }
  @Post('deliveries/:id/ready') @Roles(...ALL) ready(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.fleet.markDeliveryReady(p, id); }
  @Post('deliveries/:id/dispatch') @Roles(...SETUP) dispatch(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.fleet.dispatchDelivery(p, id); }
  @Post('deliveries/:id/stops/:stopId/decide') @Roles(...ALL) decide(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Param('stopId') stopId: string, @Body() dto: DecideStopDto) { return this.fleet.decideDeliveryStop(p, id, stopId, dto); }
  @Post('deliveries/:id/cancel') @Roles(...SETUP) cancel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CancelDto) { return this.fleet.cancelDelivery(p, id, dto); }

  @Get('fuel-logs') @Roles(...ALL) async fuelLogs(@CurrentPrincipal() p: TenantPrincipal, @Query() q: FuelQueryDto) {
    const rows = (await this.fleet.fuelLogs(p.tenantId, q)) as Array<{ id: string }>;
    const booked = await this.postings.fuelJournals(p.tenantId, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, journalNumber: booked.get(r.id) ?? null }));
  }
  @Post('fuel-logs') @Roles(...ALL) logFuel(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: FuelDto) { return this.fleet.logFuel(p, dto); }
  @Post('fuel-logs/:id/approve') @Roles(...REVIEW) async approveFuel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) {
    const row = await this.fleet.approveFuelEntry(p, id);
    if (!BOOKS.includes(p.role as UserRole)) return { ...row, books: { reason: 'Finance still has to post it to the accounts' } };
    // The approval is already saved, so a problem with the books is reported, not thrown.
    const books = await this.postings.postFuel(p.tenantId, p.userId, id).catch(() => ({ reason: 'It could not be posted; try again from this screen' }));
    return { ...row, books };
  }
  @Post('fuel-logs/:id/post') @Roles(...BOOKS) postFuel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.postings.postFuel(p.tenantId, p.userId, id); }
  @Post('fuel-logs/:id/reject') @Roles(...REVIEW) rejectFuel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: RejectFuelDto) { return this.fleet.rejectFuelEntry(p, id, dto.reason); }
}
