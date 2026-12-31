import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { CreatePayrollRunDto } from './dto/create-payroll-run.dto';
import { PayrollService } from './payroll.service';

@Controller('payroll')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class PayrollController {
  constructor(private readonly service: PayrollService) {}
  @Get('employees') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) employees(@CurrentPrincipal() p: TenantPrincipal, @Query('branchId') branchId?: string) { return this.service.employees(p.tenantId, p.userId, p.role, branchId); }
  @Post('employees') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) createEmployee(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateEmployeeDto) { return this.service.createEmployee(p.tenantId, p.userId, dto); }
  @Get('runs') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) runs(@CurrentPrincipal() p: TenantPrincipal) { return this.service.runs(p.tenantId); }
  @Post('runs') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) createRun(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreatePayrollRunDto) { return this.service.createRun(p.tenantId, p.userId, dto); }
  @Post('runs/:id/approve') @Roles(UserRole.OWNER, UserRole.ADMIN) approve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.approve(p.tenantId, p.userId, id); }
  @Post('runs/:id/cancel') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) cancel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.cancel(p.tenantId, p.userId, id); }
  @Post('runs/:id/paid') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) markPaid(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.markPaid(p.tenantId, p.userId, id); }
}
