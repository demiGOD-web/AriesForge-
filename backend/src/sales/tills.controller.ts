import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateTillDto, UpdateTillDto } from './dto/till.dto';
import { TillsService } from './tills.service';

const SET_UP = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
@Controller('tills') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class TillsController {
 constructor(private readonly service: TillsService) {}
 @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT, UserRole.STAFF) tills(@CurrentPrincipal() p: TenantPrincipal, @Query('includeInactive') inactive?: string) { return this.service.tills(p, inactive === 'true'); }
 @Get(':id/stock') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF) stock(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.tillStock(p, id); }
 @Post() @Roles(...SET_UP) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateTillDto) { return this.service.createTill(p.tenantId, p.userId, dto); }
 @Patch(':id') @Roles(...SET_UP) update(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateTillDto) { return this.service.updateTill(p.tenantId, p.userId, id, dto); }
}
