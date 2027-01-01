import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreatePlanDto, PlanStatusDto } from './dto/production.dto';
import { PlanningService } from './planning.service';

/** Production plans. A plan can change status; it never posts stock. */
@Controller('production/plans') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) plans(@CurrentPrincipal() p: TenantPrincipal) { return this.planning.overview(p.tenantId); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) @Throttle({ default: { limit: 60, ttl: 60_000 } }) createPlan(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreatePlanDto) { return this.planning.create(p.tenantId, p.userId, dto); }
  @Patch(':id/status') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) @Throttle({ default: { limit: 60, ttl: 60_000 } }) setPlanStatus(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: PlanStatusDto) { return this.planning.setStatus(p.tenantId, p.userId, id, dto.status); }
}
