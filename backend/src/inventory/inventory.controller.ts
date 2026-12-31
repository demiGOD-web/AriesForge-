import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { InventoryService } from './inventory.service';
import { CreateWarehouseDto, UpdateWarehouseDto } from './dto/create-warehouse.dto';
import { CreateStockMovementDto } from './dto/create-stock-movement.dto';
@Controller('inventory') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class InventoryController {
 constructor(private readonly service: InventoryService) {}
 @Get('warehouses') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) warehouses(@CurrentPrincipal() p: TenantPrincipal, @Query('includeInactive') inactive?: string) { return this.service.warehouses(p.tenantId, inactive === 'true'); }
 @Post('warehouses') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) createWarehouse(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateWarehouseDto) { return this.service.createWarehouse(p.tenantId, p.userId, dto); }
 @Patch('warehouses/:id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) updateWarehouse(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateWarehouseDto) { return this.service.updateWarehouse(p.tenantId, p.userId, id, dto); }
 @Get('stock') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) stock(@CurrentPrincipal() p: TenantPrincipal, @Query('warehouseId') warehouseId?: string) { return this.service.stock(p.tenantId, warehouseId); }
 @Post('movements') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) movement(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateStockMovementDto) { return this.service.createMovement(p.tenantId, p.userId, dto); }
}
