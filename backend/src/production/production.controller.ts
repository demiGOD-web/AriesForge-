import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateRunDto, ListRunsDto, ReportDto, SuggestDto } from './dto/production.dto';
import { ProductionService } from './production.service';
import { ReportsService } from './reports.service';

/** Production runs post stock (materials out, product in) and are append-only. */
@Controller('production') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ProductionController {
  constructor(private readonly service: ProductionService, private readonly reports: ReportsService) {}
  @Get('suggest') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) suggest(@CurrentPrincipal() p: TenantPrincipal, @Query() q: SuggestDto) { return this.service.suggest(p.tenantId, q); }
  @Get('runs') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListRunsDto) { return this.service.list(p.tenantId, q); }
  @Get('runs/:id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post('runs') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) @Throttle({ default: { limit: 60, ttl: 60_000 } }) createRun(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateRunDto) { return this.service.createRun(p.tenantId, p.userId, dto); }
  @Get('reports/consumption') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) consumption(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportDto) { return this.reports.consumption(p.tenantId, q); }
  @Get('reports/yield') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) yieldReport(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportDto) { return this.reports.yield(p.tenantId, q); }
}
