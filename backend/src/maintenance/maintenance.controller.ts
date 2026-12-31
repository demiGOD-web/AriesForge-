import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { BreakdownDto, CancelJobDto, CompleteJobDto, EquipmentDto, JobQueryDto, MaintRangeDto, OpenJobDto, UpdateEquipmentDto, UpdateJobDto } from './dto/maintenance.dto';
import { MaintenanceService } from './maintenance.service';

/**
 * Owners, admins and managers manage equipment and run the jobs. Anyone signed in can see equipment and jobs and report a breakdown
 * (whoever finds a machine broken should be able to say so). Accountants read the reports.
 */
const SETUP: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
const REVIEW: UserRole[] = [...SETUP, UserRole.ACCOUNTANT];
const ALL: UserRole[] = [...REVIEW, UserRole.STAFF];

@Controller('maintenance') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}
  @Get('attention') @Roles(...ALL) attention(@CurrentPrincipal() p: TenantPrincipal) { return this.maintenance.attention(p.tenantId); }
  @Get('costs') @Roles(...REVIEW) costs(@CurrentPrincipal() p: TenantPrincipal, @Query() q: MaintRangeDto) { return this.maintenance.costs(p.tenantId, q); }

  @Get('equipment') @Roles(...ALL) equipment(@CurrentPrincipal() p: TenantPrincipal) { return this.maintenance.equipment(p.tenantId); }
  @Post('equipment') @Roles(...SETUP) createEquipment(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: EquipmentDto) { return this.maintenance.createEquipment(p, dto); }
  @Get('equipment/:id') @Roles(...ALL) oneEquipment(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.maintenance.getEquipment(p.tenantId, id); }
  @Patch('equipment/:id') @Roles(...SETUP) updateEquipment(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateEquipmentDto) { return this.maintenance.updateEquipment(p, id, dto); }

  @Get('work-orders') @Roles(...ALL) workOrders(@CurrentPrincipal() p: TenantPrincipal, @Query() q: JobQueryDto) { return this.maintenance.workOrders(p.tenantId, q); }
  @Post('work-orders') @Roles(...SETUP) openJob(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: OpenJobDto) { return this.maintenance.openWorkOrder(p, dto); }
  @Post('breakdowns') @Roles(...ALL) breakdown(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: BreakdownDto) { return this.maintenance.reportBreakdown(p, dto); }
  @Post('plan-due') @Roles(...SETUP) planDue(@CurrentPrincipal() p: TenantPrincipal) { return this.maintenance.planDueServices(p); }
  @Patch('work-orders/:id') @Roles(...SETUP) updateJob(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateJobDto) { return this.maintenance.updateWorkOrder(p, id, dto); }
  @Post('work-orders/:id/start') @Roles(...SETUP) startJob(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.maintenance.startWorkOrder(p, id); }
  @Post('work-orders/:id/complete') @Roles(...SETUP) completeJob(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CompleteJobDto) { return this.maintenance.completeWorkOrder(p, id, dto); }
  @Post('work-orders/:id/cancel') @Roles(...SETUP) cancelJob(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CancelJobDto) { return this.maintenance.cancelWorkOrder(p, id, dto); }
}
