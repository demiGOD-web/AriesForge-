import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CashMovementDto, CloseSessionDto, ListSessionsDto, OpenSessionDto } from './dto/till.dto';
import { TillsService } from './tills.service';

const ALL = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT, UserRole.STAFF];
const TILL = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF];
@Controller('till-sessions') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class TillSessionsController {
 constructor(private readonly service: TillsService) {}
 @Get() @Roles(...ALL) sessions(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ListSessionsDto) { return this.service.sessions(p, q); }
 @Get(':id') @Roles(...ALL) session(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.session(p, id); }
 @Post() @Roles(...TILL) open(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: OpenSessionDto) { return this.service.openSession(p, dto); }
 @Post(':id/cash-movements') @Roles(...TILL) cash(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CashMovementDto) { return this.service.cashMovement(p, id, dto); }
 @Post(':id/close') @Roles(...TILL) close(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CloseSessionDto) { return this.service.closeSession(p, id, dto); }
}
