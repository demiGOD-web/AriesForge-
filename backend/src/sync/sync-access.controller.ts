import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { UpdateAccessDto } from './dto/access.dto';
import { SyncAccessService } from './sync-access.service';

/** Who has which job and works in which places. Owner and admin accounts only. */
@Controller('sync/access')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN)
export class SyncAccessController {
  constructor(private readonly access: SyncAccessService) {}
  @Get() @Throttle({ default: { limit: 60, ttl: 60_000 } }) list(@CurrentPrincipal() p: TenantPrincipal) { return this.access.list(p); }
  @Put(':userId') @Throttle({ default: { limit: 60, ttl: 60_000 } }) update(@CurrentPrincipal() p: TenantPrincipal, @Param('userId') userId: string, @Body() dto: UpdateAccessDto) { return this.access.update(p, userId, dto); }
}
