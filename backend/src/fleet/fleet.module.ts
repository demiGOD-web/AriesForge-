import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { AccountingModule } from '../accounting/accounting.module';
import { NumberingModule } from '../numbering/numbering.module';
import { FleetController } from './fleet.controller';
import { FleetService } from './fleet.service';
@Module({ imports: [NumberingModule, AccountingModule], controllers: [FleetController], providers: [FleetService, RolesGuard] }) export class FleetModule {}
