import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
import { ReceivablesController } from './receivables.controller';
import { ReceivablesService } from './receivables.service';
@Module({ imports: [NumberingModule], controllers: [ReceivablesController], providers: [ReceivablesService, RolesGuard] }) export class ReceivablesModule {}
