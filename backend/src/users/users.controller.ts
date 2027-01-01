import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { UsersService } from './users.service';

@Controller('users')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) list(@CurrentPrincipal() p: TenantPrincipal) { return this.users.list(p.tenantId); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateUserDto) { return this.users.create(p.tenantId, p.userId, p.role as UserRole, dto); }
  @Patch(':userId/role') @Roles(UserRole.OWNER, UserRole.ADMIN) updateRole(@CurrentPrincipal() p: TenantPrincipal, @Param('userId') id: string, @Body() dto: UpdateUserRoleDto) { return this.users.updateRole(p.tenantId, id, p.userId, p.role as UserRole, dto.role); }
  @Post(':userId/reactivate') @Roles(UserRole.OWNER, UserRole.ADMIN) reactivate(@CurrentPrincipal() p: TenantPrincipal, @Param('userId') id: string) { return this.users.reactivate(p.tenantId, id, p.userId, p.role as UserRole); }
  @Post(':userId/deactivate') @Roles(UserRole.OWNER, UserRole.ADMIN) deactivate(@CurrentPrincipal() p: TenantPrincipal, @Param('userId') id: string) { return this.users.deactivate(p.tenantId, id, p.userId, p.role as UserRole); }
}
