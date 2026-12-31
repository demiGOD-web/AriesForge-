import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { BankingService } from './banking.service';
import { BookLineDto, CreateBankAccountDto, ImportStatementDto, ListBankLinesDto, MatchLineDto, ReconcileQueryDto } from './dto/banking.dto';
import { BankReconciliationService } from './reconciliation.service';

const BANKERS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];

@Controller('banking/accounts') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class BankAccountsController {
  constructor(private readonly banking: BankingService, private readonly recon: BankReconciliationService) {}
  @Get() @Roles(...BANKERS) list(@CurrentPrincipal() p: TenantPrincipal) { return this.banking.accounts(p.tenantId); }
  @Post() @Roles(...BANKERS) create(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CreateBankAccountDto) { return this.banking.createAccount(p.tenantId, p.userId, dto); }
  @Post(':id/statement') @Roles(...BANKERS) @Throttle({ default: { limit: 30, ttl: 60_000 } }) importStatement(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ImportStatementDto) { return this.banking.importStatement(p.tenantId, p.userId, id, dto); }
  @Get(':id/lines') @Roles(...BANKERS) lines(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query() q: ListBankLinesDto) { return this.banking.lines(p.tenantId, id, q); }
  @Get(':id/reconciliation') @Roles(...BANKERS) preview(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query() q: ReconcileQueryDto) { return this.recon.preview(p.tenantId, id, q); }
  @Post(':id/reconcile') @Roles(...BANKERS) reconcile(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReconcileQueryDto) { return this.recon.record(p.tenantId, p.userId, id, dto); }
  @Get(':id/reconciliations') @Roles(...BANKERS) history(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.recon.history(p.tenantId, id); }
}

@Controller('banking/lines') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class BankLinesController {
  constructor(private readonly banking: BankingService) {}
  @Get(':id/suggestions') @Roles(...BANKERS) suggestions(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.banking.suggestions(p.tenantId, id); }
  @Post(':id/match') @Roles(...BANKERS) match(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: MatchLineDto) { return this.banking.match(p.tenantId, p.userId, id, dto.journalEntryId); }
  @Post(':id/unmatch') @Roles(...BANKERS) unmatch(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.banking.unmatch(p.tenantId, p.userId, id); }
  @Post(':id/ignore') @Roles(...BANKERS) ignore(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.banking.ignore(p.tenantId, p.userId, id); }
  @Post(':id/book') @Roles(...BANKERS) book(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: BookLineDto) { return this.banking.book(p.tenantId, p.userId, id, dto); }
}
