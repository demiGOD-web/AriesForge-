import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { BranchesService } from './branches.service';
import { CreateBranchDto } from './dto/create-branch.dto';
@Controller('branches') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class BranchesController {
  constructor(private readonly service: BranchesService) {}
  @Get() list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p.tenantId); }
  @Get(':id') get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateBranchDto) { return this.service.create(p.tenantId, p.userId, dto); }
}
