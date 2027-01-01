import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { RejectionsController } from './rejections.controller';
import { RejectionsService } from './rejections.service';

@Module({ imports: [InventoryModule, NumberingModule], controllers: [RejectionsController], providers: [RejectionsService, RolesGuard] })
export class RejectionsModule {}
