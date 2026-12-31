import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { UpdatePolicyDto } from './dto/policy.dto';
import { SyncPolicyService } from './sync-policy.service';

/** Review limits for stock counts. Owner and admin accounts only. */
@Controller('sync/policy')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(UserRole.OWNER, UserRole.ADMIN)
export class SyncPolicyController {
  constructor(private readonly policy: SyncPolicyService) {}
  @Get() @Throttle({ default: { limit: 60, ttl: 60_000 } }) get(@CurrentPrincipal() p: TenantPrincipal) { return this.policy.get(p); }
  @Put() @Throttle({ default: { limit: 30, ttl: 60_000 } }) set(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: UpdatePolicyDto) { return this.policy.set(p, dto); }
}
