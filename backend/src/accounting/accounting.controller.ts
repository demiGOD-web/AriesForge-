import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AccountingService } from './accounting.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { CreateJournalDto } from './dto/create-journal.dto';
@Controller('accounting') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class AccountingController {
  constructor(private readonly service: AccountingService) {}
  @Get('accounts') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) accounts(@CurrentPrincipal() p: TenantPrincipal) { return this.service.listAccounts(p.tenantId); }
  @Post('accounts') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) createAccount(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateAccountDto) { return this.service.createAccount(p.tenantId, p.userId, dto); }
  @Get('journals') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) journals(@CurrentPrincipal() p: TenantPrincipal, @Query('skip') skip?: string) { return this.service.listJournals(p.tenantId, Math.max(0, Math.trunc(Number(skip)) || 0)); }
  @Post('journals') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) createJournal(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateJournalDto) { return this.service.createJournal(p.tenantId, p.userId, dto); }
  @Post('journals/:id/post') @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT) post(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.service.postJournal(p.tenantId, id, p.userId); }
}
