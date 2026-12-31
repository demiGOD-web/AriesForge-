import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { TransfersController } from './transfers.controller';
import { TransfersService } from './transfers.service';

@Module({ imports: [InventoryModule, NumberingModule], controllers: [TransfersController], providers: [TransfersService, RolesGuard] })
export class TransfersModule {}
