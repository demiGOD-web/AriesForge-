import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { StockLedgerService } from './stock-ledger.service';
import { NumberingModule } from '../numbering/numbering.module';
@Module({ imports: [NumberingModule], controllers: [InventoryController], providers: [InventoryService, StockLedgerService, RolesGuard], exports: [StockLedgerService] }) export class InventoryModule {}
