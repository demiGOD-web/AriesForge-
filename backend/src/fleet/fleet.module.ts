import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
import { FleetController } from './fleet.controller';
import { FleetService } from './fleet.service';
@Module({ imports: [NumberingModule], controllers: [FleetController], providers: [FleetService, RolesGuard] }) export class FleetModule {}
