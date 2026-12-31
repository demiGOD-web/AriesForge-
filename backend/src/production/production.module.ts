import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { RecipesModule } from '../recipes/recipes.module';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';

@Module({ imports: [InventoryModule, NumberingModule, RecipesModule], controllers: [ProductionController], providers: [ProductionService, RolesGuard] })
export class ProductionModule {}
