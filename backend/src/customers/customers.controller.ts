import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CustomersService } from './customers.service';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
@Controller('customers') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class CustomersController {
  constructor(private readonly service: CustomersService) {}
  @Get() list(@CurrentPrincipal() p: TenantPrincipal, @Query('skip') skip?: string) { return this.service.list(p.tenantId, Math.max(0, Math.trunc(Number(skip)) || 0)); }
  @Get(':id') get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateCustomerDto) { return this.service.create(p.tenantId, p.userId, dto); }
  @Patch(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) update(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateCustomerDto) { return this.service.update(p.tenantId, p.userId, id, dto); }
}
