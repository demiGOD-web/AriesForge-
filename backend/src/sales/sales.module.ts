import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { SaleReturnsController } from './sale-returns.controller';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
import { TaxRatesController } from './tax-rates.controller';
import { TaxRatesService } from './tax-rates.service';
import { TillSessionsController } from './till-sessions.controller';
import { TillsController } from './tills.controller';
import { TillsService } from './tills.service';

@Module({
 imports: [InventoryModule, NumberingModule],
 controllers: [TillsController, TillSessionsController, SalesController, SaleReturnsController, TaxRatesController],
 providers: [TillsService, SalesService, TaxRatesService, RolesGuard],
}) export class SalesModule {}
