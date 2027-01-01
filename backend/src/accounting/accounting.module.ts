import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
import { AccountingController } from './accounting.controller';
import { AccountingLedgerController, AccountingPostingsController, AccountingReportsController, AccountingSetupController } from './accounting-books.controller';
import { AccountingService } from './accounting.service';
import { AccountingSetupService } from './accounting-setup.service';
import { LedgerService } from './ledger.service';
import { PostingService } from './posting.service';
import { AccountingReportsService } from './reports.service';
@Module({
  imports: [NumberingModule],
  controllers: [AccountingController, AccountingSetupController, AccountingPostingsController, AccountingLedgerController, AccountingReportsController],
  providers: [AccountingService, AccountingSetupService, PostingService, LedgerService, AccountingReportsService, RolesGuard],
  exports: [AccountingService, PostingService],
}) export class AccountingModule {}
