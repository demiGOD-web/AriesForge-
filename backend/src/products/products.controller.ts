import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ProductsService } from './products.service';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateVariantDto, UpdateVariantDto } from './dto/create-variant.dto';
import { ListProductsDto } from './dto/list-products.dto';
import { UpdateProductDto } from './dto/update-product.dto';

/** Items: raw materials and finished products, with sizes (variants) for products. */
@Controller('products') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ProductsController {
  constructor(private readonly service: ProductsService) {}
  @Get() list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListProductsDto) { return this.service.list(p.tenantId, q); }
  @Get(':id') get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateProductDto) { return this.service.create(p.tenantId, p.userId, dto); }
  @Patch(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) update(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateProductDto) { return this.service.update(p.tenantId, p.userId, id, dto); }
  @Post(':id/variants') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) addVariant(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CreateVariantDto) { return this.service.addVariant(p.tenantId, p.userId, id, dto); }
  @Patch(':id/variants/:variantId') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) updateVariant(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Param('variantId') variantId: string, @Body() dto: UpdateVariantDto) { return this.service.updateVariant(p.tenantId, p.userId, id, variantId, dto); }
}
