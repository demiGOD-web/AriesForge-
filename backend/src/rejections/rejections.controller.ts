import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import type { TenantPrincipal } from '../common/interfaces/principal.interface';
import { DecideRejectionDto, RaiseRejectionDto } from './rejections.dto';
import { RejectionsService } from './rejections.service';

const RAISERS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF];
const REVIEWERS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];

@Controller('rejections') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class RejectionsController {
  constructor(private readonly service: RejectionsService) {}
  @Get() @Roles(...RAISERS, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p); }
  @Get('places') @Roles(...RAISERS) places(@CurrentPrincipal() p: TenantPrincipal) { return this.service.places(p); }
  @Post() @Roles(...RAISERS) raise(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: RaiseRejectionDto) { return this.service.raise(p, dto); }
  @Post(':id/decide') @Roles(...REVIEWERS) decide(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: DecideRejectionDto) { return this.service.decide(p, id, dto.approve, dto.note); }
}
