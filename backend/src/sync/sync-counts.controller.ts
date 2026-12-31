import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ApproveCountDto, RecountDto, RejectCountDto } from './dto/review-count.dto';
import { SyncCountsService } from './sync-counts.service';

/** Review of stock counts sent by devices. Who may see or decide is checked in the service from the person's job and places. */
@Controller('sync/counts')
@UseGuards(JwtAuthGuard, TenantGuard)
export class SyncCountsController {
  constructor(private readonly counts: SyncCountsService) {}
  @Get('pending') @Throttle({ default: { limit: 60, ttl: 60_000 } }) pending(@CurrentPrincipal() p: TenantPrincipal) { return this.counts.pending(p); }
  @Get('spot-checks') @Throttle({ default: { limit: 60, ttl: 60_000 } }) spotChecks(@CurrentPrincipal() p: TenantPrincipal) { return this.counts.spotChecks(p); }
  @Post(':serverSeq/approve') @Throttle({ default: { limit: 60, ttl: 60_000 } }) approve(@CurrentPrincipal() p: TenantPrincipal, @Param('serverSeq') s: string, @Body() dto: ApproveCountDto) { return this.counts.approve(p, s, dto); }
  @Post(':serverSeq/recount') @Throttle({ default: { limit: 60, ttl: 60_000 } }) recount(@CurrentPrincipal() p: TenantPrincipal, @Param('serverSeq') s: string, @Body() dto: RecountDto) { return this.counts.recount(p, s, dto); }
  @Post(':serverSeq/reject') @Throttle({ default: { limit: 60, ttl: 60_000 } }) reject(@CurrentPrincipal() p: TenantPrincipal, @Param('serverSeq') s: string, @Body() dto: RejectCountDto) { return this.counts.reject(p, s, dto); }
}
