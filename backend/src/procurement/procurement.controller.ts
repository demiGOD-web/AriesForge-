import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ProcurementService } from './procurement.service';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { UpdateSupplierDto } from './dto/update-supplier.dto';
import { CreatePurchaseOrderDto } from './dto/create-purchase-order.dto';
import { ListPurchaseOrdersDto, ReasonDto, ReceiveGoodsDto } from './dto/procurement.dto';

const READ = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT];
const BUY = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
@Controller('procurement') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ProcurementController {
 constructor(private readonly service: ProcurementService) {}
 @Get('suppliers') @Roles(...READ) suppliers(@CurrentPrincipal() p: TenantPrincipal, @Query('includeInactive') inactive?: string) { return this.service.suppliers(p.tenantId, inactive === 'true'); }
 @Post('suppliers') @Roles(...BUY) createSupplier(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateSupplierDto) { return this.service.createSupplier(p.tenantId, p.userId, dto); }
 @Patch('suppliers/:id') @Roles(...BUY) updateSupplier(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateSupplierDto) { return this.service.updateSupplier(p.tenantId, p.userId, id, dto); }
 @Get('purchase-orders') @Roles(...READ) purchaseOrders(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListPurchaseOrdersDto) { return this.service.purchaseOrders(p.tenantId, q); }
 @Get('purchase-orders/:id') @Roles(...READ) purchaseOrder(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.purchaseOrder(p.tenantId, id); }
 @Get('purchase-orders/:id/match') @Roles(...READ) match(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.match(p.tenantId, id); }
 @Post('purchase-orders') @Roles(...BUY) createPO(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreatePurchaseOrderDto) { return this.service.createPurchaseOrder(p.tenantId, p.userId, dto); }
 @Post('purchase-orders/:id/approve') @Roles(UserRole.OWNER, UserRole.ADMIN) approve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.approve(p.tenantId, p.userId, id); }
 @Post('purchase-orders/:id/receipts') @Roles(...BUY) @Throttle({ default: { limit: 60, ttl: 60_000 } }) receiveGoods(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReceiveGoodsDto) { return this.service.receiveGoods(p.tenantId, p.userId, id, dto); }
 @Post('purchase-orders/:id/receive') @Roles(...BUY) receive(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body('warehouseId') warehouseId: string) { if (typeof warehouseId !== 'string' || !warehouseId) throw new BadRequestException('warehouseId is required'); return this.service.receiveGoods(p.tenantId, p.userId, id, { warehouseId }); }  // older callers: receive everything outstanding
 @Post('purchase-orders/:id/cancel') @Roles(UserRole.OWNER, UserRole.ADMIN) cancel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReasonDto) { return this.service.cancel(p.tenantId, p.userId, id, dto); }
 @Post('purchase-orders/:id/close') @Roles(UserRole.OWNER, UserRole.ADMIN) close(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReasonDto) { return this.service.close(p.tenantId, p.userId, id, dto); }
}
