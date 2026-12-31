import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { PullSyncDto } from './dto/pull-sync.dto';
import { PushSyncDto } from './dto/push-sync.dto';
import { SyncCountsService } from './sync-counts.service';
import { SyncService } from './sync.service';

/** For the desktop and mobile apps. Any signed-in member of the company; data is always limited to their own company. */
@Controller('sync')
@UseGuards(JwtAuthGuard, TenantGuard)
export class SyncController {
  constructor(private readonly sync: SyncService, private readonly counts: SyncCountsService) {}
  @Post('push') @Throttle({ default: { limit: 30, ttl: 60_000 } }) push(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: PushSyncDto) { return this.sync.push(p, dto); }
  @Get('pull') @Throttle({ default: { limit: 60, ttl: 60_000 } }) pull(@CurrentPrincipal() p: TenantPrincipal, @Query() q: PullSyncDto) { return this.sync.pull(p, q); }
  /** Any signed-in member: the counts they sent and what became of them (waiting, approved, sent back for a recount, rejected). */
  @Get('counts/mine') @Throttle({ default: { limit: 60, ttl: 60_000 } }) mine(@CurrentPrincipal() p: TenantPrincipal) { return this.counts.mine(p); }
}
