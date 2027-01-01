import { Body, Controller, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateRecipeDto, ListRecipesDto, ReplaceLinesDto, UpdateRecipeDto } from './dto/recipe.dto';
import { RecipesService } from './recipes.service';

/** Recipes and sub-recipes. Recipes are switched off, never deleted, so old production runs stay explainable. */
@Controller('recipes') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class RecipesController {
  constructor(private readonly service: RecipesService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListRecipesDto) { return this.service.list(p.tenantId, q); }
  @Get(':id/preview') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) preview(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query('outputQty') outputQty: string) { return this.service.preview(p.tenantId, id, Number(outputQty)); }
  @Get(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateRecipeDto) { return this.service.create(p.tenantId, p.userId, dto); }
  @Patch(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) update(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateRecipeDto) { return this.service.update(p.tenantId, p.userId, id, dto); }
  @Put(':id/lines') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) replaceLines(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReplaceLinesDto) { return this.service.replaceLines(p.tenantId, p.userId, id, dto); }
}
