import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CreateSheetDto } from './dto/sheet.dto';
import { SyncSheetsService } from './sync-sheets.service';

/** Count sheets. Who may do what is decided by job and place inside the service (see count-access.ts). */
@Controller('sync/sheets')
@UseGuards(JwtAuthGuard, TenantGuard)
export class SyncSheetsController {
  constructor(private readonly sheets: SyncSheetsService) {}
  @Get() @Throttle({ default: { limit: 60, ttl: 60_000 } }) list(@CurrentPrincipal() p: TenantPrincipal) { return this.sheets.list(p); }
  @Get('overview') @Throttle({ default: { limit: 60, ttl: 60_000 } }) overview(@CurrentPrincipal() p: TenantPrincipal) { return this.sheets.overview(p); }
  @Get('options') @Throttle({ default: { limit: 60, ttl: 60_000 } }) options(@CurrentPrincipal() p: TenantPrincipal) { return this.sheets.options(p); }
  @Post() @Throttle({ default: { limit: 30, ttl: 60_000 } }) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateSheetDto) { return this.sheets.create(p, dto); }
  @Post(':id/close') @Throttle({ default: { limit: 30, ttl: 60_000 } }) close(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.sheets.close(p, id); }
}
