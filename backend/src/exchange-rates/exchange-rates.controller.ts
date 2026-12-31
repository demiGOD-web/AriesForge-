import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateExchangeRateDto } from './dto/create-exchange-rate.dto';
import { ExchangeRatesService } from './exchange-rates.service';
@Controller('exchange-rates') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ExchangeRatesController { constructor(private readonly service: ExchangeRatesService) {} @Get() list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p.tenantId); } @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateExchangeRateDto) { return this.service.create(p.tenantId, p.userId, dto); } }
