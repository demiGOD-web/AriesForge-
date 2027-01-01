import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { IssueInvoiceDto, VoidInvoiceDto } from './dto/invoice-actions.dto';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { InvoicesService } from './invoices.service';
@Controller('invoices') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class InvoicesController { constructor(private readonly service: InvoicesService) {} @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p.tenantId); } @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateInvoiceDto) { return this.service.create(p.tenantId, p.userId, dto); } 
  @Post(':id/issue') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) issue(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: IssueInvoiceDto) { return this.service.issue(p.tenantId, p.userId, id, dto.taxConfigurationId); }
  @Post(':id/void') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) voidInvoice(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: VoidInvoiceDto) { return this.service.voidInvoice(p.tenantId, p.userId, id, dto.reason); }
}
