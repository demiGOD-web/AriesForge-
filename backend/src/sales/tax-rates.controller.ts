import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateTaxRateDto, UpdateTaxRateDto } from './dto/tax-rate.dto';
import { TaxRatesService } from './tax-rates.service';

const SET_UP = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];
@Controller('tax-rates') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class TaxRatesController {
 constructor(private readonly service: TaxRatesService) {}
 @Get() @Roles(...SET_UP, UserRole.MANAGER) taxRates(@CurrentPrincipal() p: TenantPrincipal, @Query('countryCode') countryCode?: string) { return this.service.taxRates(p.tenantId, countryCode); }
 @Post() @Roles(...SET_UP) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateTaxRateDto) { return this.service.createTaxRate(p.tenantId, p.userId, dto); }
 @Patch(':id') @Roles(...SET_UP) update(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateTaxRateDto) { return this.service.updateTaxRate(p.tenantId, p.userId, id, dto); }
}
