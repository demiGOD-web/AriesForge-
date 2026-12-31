import { Body, Controller, Get, Header, Post, StreamableFile, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ActivateCountryDto } from './dto/activate-country.dto';
import { AssistantSettingDto } from './dto/assistant-setting.dto';
import { TenantService } from './tenant.service';
import { CompanyExportService } from './company-export.service';
@Controller('tenant') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class TenantController {
  constructor(private readonly service: TenantService, private readonly exporter: CompanyExportService) {}
  /** The owner's own data as a download. Rate limited; every download is audited. */
  @Get('export') @Roles(UserRole.OWNER) @Throttle({ default: { limit: 3, ttl: 3_600_000 } }) @Header('Cache-Control', 'no-store')
  async exportData(@CurrentPrincipal() p: TenantPrincipal) {
    const stream = await this.exporter.start(p.tenantId, p.userId);
    return new StreamableFile(stream, { type: 'application/x-ndjson; charset=utf-8', disposition: 'attachment; filename="ariesforge-company-export.jsonl"' });
  }
  @Get('countries') listCountries(@CurrentPrincipal() p: TenantPrincipal) { return this.service.listCountries(p.tenantId); }
  @Post('countries') @Roles(UserRole.OWNER, UserRole.ADMIN) activateCountry(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ActivateCountryDto) { return this.service.activateCountry(p.tenantId, p.userId, dto); }
  @Post('assistant') @Roles(UserRole.OWNER) setAssistant(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: AssistantSettingDto) { return this.service.setAssistantOwnerEnabled(p.tenantId, p.userId, dto.enabled); }
}
