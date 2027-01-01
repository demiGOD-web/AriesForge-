import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InventoryModule } from '../inventory/inventory.module';
import { NumberingModule } from '../numbering/numbering.module';
import { RecipesModule } from '../recipes/recipes.module';
import { ProductionController } from './production.controller';
import { DepartmentsController } from './departments.controller';
import { PlanningController } from './planning.controller';
import { ProductionService } from './production.service';
import { PlanningService } from './planning.service';
import { ReportsService } from './reports.service';

@Module({ imports: [InventoryModule, NumberingModule, RecipesModule], controllers: [ProductionController, PlanningController, DepartmentsController], providers: [ProductionService, PlanningService, ReportsService, RolesGuard] })
export class ProductionModule {}
