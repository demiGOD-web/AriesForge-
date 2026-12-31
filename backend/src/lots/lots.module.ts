import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { LotsController } from './lots.controller';
import { LotsService } from './lots.service';

@Module({ imports: [InventoryModule], controllers: [LotsController], providers: [LotsService, RolesGuard] })
export class LotsModule {}
