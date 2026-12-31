import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { AccountingModule } from '../accounting/accounting.module';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { ProcurementController } from './procurement.controller';
import { ProcurementService } from './procurement.service';
import { SupplierBillsController } from './supplier-bills.controller';
import { SupplierBillsService } from './supplier-bills.service';
@Module({ imports: [InventoryModule, NumberingModule, AccountingModule], controllers: [ProcurementController, SupplierBillsController], providers: [ProcurementService, SupplierBillsService, RolesGuard] }) export class ProcurementModule {}
