import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { InvoicesService } from './invoices.service';
@Controller('invoices') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class InvoicesController { constructor(private readonly service: InvoicesService) {} @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p.tenantId); } @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateInvoiceDto) { return this.service.create(p.tenantId, p.userId, dto); } }
