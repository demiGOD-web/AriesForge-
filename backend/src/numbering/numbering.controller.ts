import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { UpdateSeriesDto } from './dto/update-series.dto';
import { NumberingService } from './numbering.service';

/** Document number series. There is deliberately no route that hands out a number: numbers are issued by the server
 *  while it saves the document, so a client cannot burn numbers or skip ahead. */
@Controller('numbering') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class NumberingController {
  constructor(private readonly service: NumberingService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal) { return this.service.list(p.tenantId); }
  @Put(':key') @Roles(UserRole.OWNER, UserRole.ADMIN) @Throttle({ default: { limit: 30, ttl: 60_000 } }) update(@CurrentPrincipal() p: TenantPrincipal, @Param('key') key: string, @Body() dto: UpdateSeriesDto) { return this.service.update(p.tenantId, p.userId, key, dto); }
}
