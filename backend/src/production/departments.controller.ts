import { Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { IsBoolean, IsString, Length, Matches } from 'class-validator';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';

export class DepartmentDto {
  @IsString() @Length(1, 60) @Matches(/\S/, { message: 'name cannot be blank' }) name!: string;
}
export class DepartmentStateDto {
  @IsBoolean() isActive!: boolean;
}

@Controller('production/departments') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class DepartmentsController {
  constructor(private readonly db: TenantPrismaService) {}

  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT)
  list(@CurrentPrincipal() p: TenantPrincipal) {
    return this.db.run(p.tenantId, (tx) => tx.productionDepartment.findMany({ where: { tenantId: p.tenantId }, orderBy: { name: 'asc' }, take: 200 }));
  }

  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER)
  async create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: DepartmentDto) {
    try {
      return await this.db.runAudited(p.tenantId, p.userId, (tx) => tx.productionDepartment.create({ data: { tenantId: p.tenantId, name: dto.name.trim() } }),
        { action: 'PRODUCTION_DEPARTMENT_CREATED', entityType: 'ProductionDepartment', entityId: (r) => r.id });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('That department already exists');
      throw err;
    }
  }

  @Patch(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER)
  setState(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: DepartmentStateDto) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const done = await tx.productionDepartment.updateMany({ where: { tenantId: p.tenantId, id }, data: { isActive: dto.isActive } });
      if (!done.count) throw new NotFoundException('Department not found');
      return { id, isActive: dto.isActive };
    }, { action: 'PRODUCTION_DEPARTMENT_UPDATED', entityType: 'ProductionDepartment', entityId: () => id });
  }
}
