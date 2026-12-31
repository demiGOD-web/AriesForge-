import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CancelTransferDto, ListTransfersDto, ReceiveTransferDto, ResolveDiscrepancyDto, SendTransferDto } from './dto/transfers.dto';
import { TransfersService } from './transfers.service';

/** Transfers between places. They post stock, so they are never edited or deleted; a mistake is cancelled or resolved. */
@Controller('transfers') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class TransfersController {
  constructor(private readonly service: TransfersService) {}
  @Get() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) list(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListTransfersDto) { return this.service.list(p.tenantId, q); }
  @Get(':id') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT) get(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.get(p.tenantId, id); }
  @Post() @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) @Throttle({ default: { limit: 60, ttl: 60_000 } }) send(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: SendTransferDto) { return this.service.send(p.tenantId, p.userId, dto); }
  @Post(':id/receive') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) @Throttle({ default: { limit: 60, ttl: 60_000 } }) receive(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReceiveTransferDto) { return this.service.receive(p.tenantId, p.userId, id, dto); }
  @Post(':id/cancel') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER) cancel(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CancelTransferDto) { return this.service.cancel(p.tenantId, p.userId, id, dto); }
  @Post(':id/resolve') @Roles(UserRole.OWNER, UserRole.ADMIN) resolve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ResolveDiscrepancyDto) { return this.service.resolve(p.tenantId, p.userId, id, dto); }
}
