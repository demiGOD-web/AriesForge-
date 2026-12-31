import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AgeingQueryDto, ListPaymentsDto, ReceivePaymentDto, SetCreditLimitDto, StatementQueryDto, VoidPaymentDto } from './dto/receivables.dto';
import { ReceivablesService } from './receivables.service';

const BOOKKEEPERS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];
const READERS: UserRole[] = [...BOOKKEEPERS, UserRole.MANAGER];

/** Customer accounts: credit limits, sales on account, payments received, statements and ageing. */
@Controller('receivables') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ReceivablesController {
  constructor(private readonly service: ReceivablesService) {}
  @Get('customers') @Roles(...READERS) customers(@CurrentPrincipal() p: TenantPrincipal) { return this.service.customers(p.tenantId); }
  /** Open to everyone who sells: the till needs to know how much credit is left. */
  @Get('customers/:id/balance') @Roles(...READERS, UserRole.STAFF) balance(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.balance(p.tenantId, id); }
  @Put('customers/:id/credit-limit') @Roles(...BOOKKEEPERS) setLimit(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: SetCreditLimitDto) { return this.service.setCreditLimit(p, id, dto.creditLimit); }
  @Get('customers/:id/statement') @Roles(...READERS) statement(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query() q: StatementQueryDto) { return this.service.statement(p.tenantId, id, q); }
  @Get('ageing') @Roles(...READERS) ageing(@CurrentPrincipal() p: TenantPrincipal, @Query() q: AgeingQueryDto) { return this.service.ageing(p.tenantId, q.asOf); }
  @Get('payments') @Roles(...READERS) payments(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListPaymentsDto) { return this.service.payments(p.tenantId, q); }
  @Post('payments') @Roles(...BOOKKEEPERS) @Throttle({ default: { limit: 60, ttl: 60_000 } }) receive(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ReceivePaymentDto) { return this.service.receivePayment(p, dto); }
  @Post('payments/:id/void') @Roles(...BOOKKEEPERS) voidPayment(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: VoidPaymentDto) { return this.service.voidCustomerPayment(p, id, dto.reason); }
}
