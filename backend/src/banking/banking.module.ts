import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
import { BankAccountsController, BankLinesController } from './banking.controller';
import { BankingService } from './banking.service';
import { BankReconciliationService } from './reconciliation.service';
@Module({ imports: [NumberingModule], controllers: [BankAccountsController, BankLinesController], providers: [BankingService, BankReconciliationService, RolesGuard] }) export class BankingModule {}
