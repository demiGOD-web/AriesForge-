import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
import { MaintenanceController } from './maintenance.controller';
import { MaintenanceService } from './maintenance.service';
@Module({ imports: [NumberingModule], controllers: [MaintenanceController], providers: [MaintenanceService, RolesGuard] }) export class MaintenanceModule {}
