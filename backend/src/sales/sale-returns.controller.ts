import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateReturnDto, ListReturnsDto } from './dto/sale.dto';
import { SalesService } from './sales.service';

const TAKE = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
@Controller('sale-returns') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class SaleReturnsController {
 constructor(private readonly service: SalesService) {}
 @Get() @Roles(...TAKE, UserRole.ACCOUNTANT) returns(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListReturnsDto) { return this.service.saleReturns(p, q); }
 @Get(':id') @Roles(...TAKE, UserRole.ACCOUNTANT) one(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.saleReturn(p.tenantId, id); }
 @Post() @Roles(...TAKE) @Throttle({ default: { limit: 60, ttl: 60_000 } }) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateReturnDto) { return this.service.createReturn(p, dto); }
}
