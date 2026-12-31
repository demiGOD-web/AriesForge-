import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AcceptLegalDto } from './dto/accept-legal.dto';
import { LegalService } from './legal.service';

/** Any signed-in member may read their own status and agree for themselves; there is no role check and no way to agree for someone else. */
@Controller('legal')
@UseGuards(JwtAuthGuard, TenantGuard)
export class LegalController {
  constructor(private readonly legal: LegalService) {}
  @Get('status') status(@CurrentPrincipal() p: TenantPrincipal) { return this.legal.status(p); }
  @Post('accept') @Throttle({ default: { limit: 10, ttl: 60_000 } }) accept(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: AcceptLegalDto) { return this.legal.accept(p, dto); }
}
