import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateSaleDto, ListSalesDto } from './dto/sale.dto';
import { SalesService } from './sales.service';

const SELL = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF];
@Controller('sales') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class SalesController {
 constructor(private readonly service: SalesService) {}
 @Get() @Roles(...SELL, UserRole.ACCOUNTANT) sales(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListSalesDto) { return this.service.sales(p, q); }
 @Get(':id') @Roles(...SELL, UserRole.ACCOUNTANT) sale(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.sale(p, id); }
 @Post('quote') @Roles(...SELL) @Throttle({ default: { limit: 240, ttl: 60_000 } }) quote(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateSaleDto) { return this.service.quoteSale(p, dto); }
 @Post() @Roles(...SELL) @Throttle({ default: { limit: 240, ttl: 60_000 } }) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateSaleDto) { return this.service.createSale(p, dto); }
}
