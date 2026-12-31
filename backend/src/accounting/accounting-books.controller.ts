import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AccountingSetupService } from './accounting-setup.service';
import { LedgerService } from './ledger.service';
import { PostingService } from './posting.service';
import { AccountingReportsService } from './reports.service';
import { CloseYearDto, ReportQueryDto, ReverseJournalDto, RunPostingsDto, SetLockDto, SetMappingDto } from './dto/accounting-books.dto';

const BOOKKEEPERS: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.ACCOUNTANT];

/** Account roles, the standard chart and the closed-period date. */
@Controller('accounting') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class AccountingSetupController {
  constructor(private readonly setup: AccountingSetupService) {}
  @Get('mappings') @Roles(...BOOKKEEPERS) mappings(@CurrentPrincipal() p: TenantPrincipal) { return this.setup.mappings(p.tenantId); }
  @Put('mappings/:role') @Roles(...BOOKKEEPERS) setMapping(@CurrentPrincipal() p: TenantPrincipal, @Param('role') role: string, @Body() dto: SetMappingDto) { return this.setup.setMapping(p.tenantId, p.userId, role, dto.accountId); }
  @Post('chart/seed') @Roles(...BOOKKEEPERS) seed(@CurrentPrincipal() p: TenantPrincipal) { return this.setup.seedChart(p.tenantId, p.userId); }
  @Get('lock') @Roles(...BOOKKEEPERS) lock(@CurrentPrincipal() p: TenantPrincipal) { return this.setup.lock(p.tenantId); }
  @Put('lock') @Roles(...BOOKKEEPERS) setLock(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: SetLockDto) { return this.setup.setLock(p, dto.lockedThrough, dto.reason); }
}

/** Journals made from till sessions and goods receipts. */
@Controller('accounting/postings') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class AccountingPostingsController {
  constructor(private readonly postings: PostingService) {}
  @Get('pending') @Roles(...BOOKKEEPERS) pending(@CurrentPrincipal() p: TenantPrincipal) { return this.postings.pending(p.tenantId); }
  @Get('attention') @Roles(...BOOKKEEPERS) attention(@CurrentPrincipal() p: TenantPrincipal) { return this.postings.attention(p.tenantId); }
  @Post('run') @Roles(...BOOKKEEPERS) run(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: RunPostingsDto) { return this.postings.postPending(p.tenantId, p.userId, dto.limit); }
}

/** Reversals and the year-end close. */
@Controller('accounting') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class AccountingLedgerController {
  constructor(private readonly ledger: LedgerService) {}
  @Post('journals/:id/reverse') @Roles(...BOOKKEEPERS) reverse(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ReverseJournalDto) { return this.ledger.reverseJournal(p.tenantId, p.userId, id, dto); }
  @Post('close-year') @Roles(UserRole.OWNER, UserRole.ADMIN) closeYear(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CloseYearDto) { return this.ledger.closeYear(p.tenantId, p.userId, dto); }
}

@Controller('accounting') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class AccountingReportsController {
  constructor(private readonly reports: AccountingReportsService) {}
  @Get('trial-balance') @Roles(...BOOKKEEPERS) trial(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportQueryDto) { return this.reports.trialBalance(p.tenantId, q); }
  @Get('profit-and-loss') @Roles(...BOOKKEEPERS) pnl(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportQueryDto) { return this.reports.profitAndLoss(p.tenantId, q); }
  @Get('production-variances') @Roles(...BOOKKEEPERS) variances(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportQueryDto) { return this.reports.productionVariances(p.tenantId, q); }
  @Get('balance-sheet') @Roles(...BOOKKEEPERS) sheet(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ReportQueryDto) { return this.reports.balanceSheet(p.tenantId, q); }
}
