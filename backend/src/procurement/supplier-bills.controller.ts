import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateSupplierBillDto, ListSupplierBillsDto, PaySupplierBillDto, VoidBillDto } from './dto/supplier-bills.dto';
import { SupplierBillsService } from './supplier-bills.service';

const PAYABLES = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];
/** Bills from suppliers: enter, approve (a second person), pay, void. */
@Controller('procurement/supplier-bills') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class SupplierBillsController {
  constructor(private readonly bills: SupplierBillsService) {}
  @Get() @Roles(...PAYABLES, UserRole.MANAGER) list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListSupplierBillsDto) { return this.bills.list(p.tenantId, q); }
  @Get(':id') @Roles(...PAYABLES, UserRole.MANAGER) get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.bills.get(p.tenantId, id); }
  @Post() @Roles(...PAYABLES) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateSupplierBillDto) { return this.bills.createBill(p.tenantId, p.userId, dto); }
  @Post(':id/approve') @Roles(...PAYABLES) approve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.bills.approveBill(p.tenantId, p.userId, id); }
  @Post(':id/void') @Roles(...PAYABLES) voidBill(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: VoidBillDto) { return this.bills.voidBill(p.tenantId, p.userId, id, dto.reason); }
  @Post(':id/payments') @Roles(...PAYABLES) pay(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: PaySupplierBillDto) { return this.bills.payBill(p.tenantId, p.userId, id, dto); }
}
