import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ListLotsDto, SetQualityDto } from './dto/lots.dto';
import { LotsService } from './lots.service';

/** Lots are created by receipts, production and transfers. Here they are read, and put on hold or released. */
@Controller('lots') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class LotsController {
  constructor(private readonly service: LotsService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListLotsDto) { return this.service.list(p.tenantId, q); }
  @Get(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Patch(':id/quality') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) setQuality(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: SetQualityDto) { return this.service.setQuality(p.tenantId, p.userId, id, dto); }
}
