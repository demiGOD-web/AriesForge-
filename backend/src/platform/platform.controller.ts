import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PlatformLoginDto } from './dto/platform-login.dto';
import { DeleteTenantDto, ListAuditDto, ListTenantsDto, ReactivateTenantDto, SessionActionDto, SuspendTenantDto, UpdateLicenseDto, UpdateTenantAssistantDto } from './dto/tenant-actions.dto';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformTenantsService } from './platform-tenants.service';
import { PlatformSecurityService } from './platform-security.service';
import { PlatformJwtGuard, PlatformNetworkGuard } from './platform.guards';
import { PlatformPrincipal } from './platform-secret';
import { Admin } from './platform-admin.decorator';
import { PlatformLegalService } from './platform-legal.service';
import { PublishLegalVersionDto } from './dto/legal-version.dto';

/**
 * SaaS-owner console API (/api/platform/*). Never reads a tenant id from a tenant token: it has its own
 * login, its own token (typ "platform", separate secret) and its own database connection.
 */
@Controller('platform')
@UseGuards(PlatformNetworkGuard)
export class PlatformController {
  constructor(private readonly auth: PlatformAuthService, private readonly tenants: PlatformTenantsService, private readonly security: PlatformSecurityService, private readonly legal: PlatformLegalService) {}

  @Post('auth/login') @Throttle({ default: { limit: 5, ttl: 60_000 } })
  login(@Body() dto: PlatformLoginDto) { return this.auth.login(dto); }

  @Get('me') @UseGuards(PlatformJwtGuard)
  me(@Admin() admin: PlatformPrincipal) { return { adminId: admin.adminId, email: admin.email, name: admin.name }; }

  @Get('stats') @UseGuards(PlatformJwtGuard)
  stats() { return this.tenants.stats(); }

  @Get('tenants') @UseGuards(PlatformJwtGuard)
  list(@Query() q: ListTenantsDto) { return this.tenants.list(q); }

  @Get('tenants/:id') @UseGuards(PlatformJwtGuard)
  get(@Param('id') id: string) { return this.tenants.get(id); }

  @Post('tenants/:id/suspend') @UseGuards(PlatformJwtGuard)
  suspend(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: SuspendTenantDto) { return this.tenants.suspend(a.adminId, id, dto); }

  @Post('tenants/:id/reactivate') @UseGuards(PlatformJwtGuard)
  reactivate(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: ReactivateTenantDto) { return this.tenants.reactivate(a.adminId, id, dto); }

  @Post('tenants/:id/delete') @UseGuards(PlatformJwtGuard)
  remove(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: DeleteTenantDto) { return this.tenants.softDelete(a.adminId, id, dto); }

  @Post('tenants/:id/restore') @UseGuards(PlatformJwtGuard)
  restore(@Admin() a: PlatformPrincipal, @Param('id') id: string) { return this.tenants.restore(a.adminId, id); }

  @Get('tenants/:id/users') @UseGuards(PlatformJwtGuard)
  users(@Param('id') id: string) { return this.security.users(id); }

  @Post('tenants/:id/sign-out') @UseGuards(PlatformJwtGuard)
  signOutCompany(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: SessionActionDto) { return this.security.signOutCompany(a.adminId, id, dto); }

  @Post('tenants/:id/users/:userId/sign-out') @UseGuards(PlatformJwtGuard)
  signOutUser(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Param('userId') userId: string, @Body() dto: SessionActionDto) { return this.security.signOutUser(a.adminId, id, userId, dto); }

  @Post('tenants/:id/users/:userId/lock') @UseGuards(PlatformJwtGuard)
  lockUser(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Param('userId') userId: string, @Body() dto: SessionActionDto) { return this.security.lockUser(a.adminId, id, userId, dto); }

  @Post('tenants/:id/users/:userId/unlock') @UseGuards(PlatformJwtGuard)
  unlockUser(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Param('userId') userId: string, @Body() dto: SessionActionDto) { return this.security.unlockUser(a.adminId, id, userId, dto); }

  @Patch('tenants/:id/license') @UseGuards(PlatformJwtGuard)
  license(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: UpdateLicenseDto) { return this.tenants.updateLicense(a.adminId, id, dto); }

  @Patch('tenants/:id/assistant') @UseGuards(PlatformJwtGuard)
  assistant(@Admin() a: PlatformPrincipal, @Param('id') id: string, @Body() dto: UpdateTenantAssistantDto) { return this.tenants.updateAssistant(a.adminId, id, dto); }

  @Get('audit') @UseGuards(PlatformJwtGuard)
  audit(@Query() q: ListAuditDto) { return this.tenants.auditLog(q); }

  @Get('legal/versions') @UseGuards(PlatformJwtGuard)
  legalVersions() { return this.legal.list(); }

  @Post('legal/versions') @UseGuards(PlatformJwtGuard)
  publishLegal(@Admin() a: PlatformPrincipal, @Body() dto: PublishLegalVersionDto) { return this.legal.publish(a.adminId, dto); }
}
