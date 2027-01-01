import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InvoicesController } from './invoices.controller';
import { NumberingModule } from '../numbering/numbering.module';
import { InvoicesService } from './invoices.service';
@Module({ imports: [NumberingModule], controllers: [InvoicesController], providers: [InvoicesService, RolesGuard] }) export class InvoicesModule {}
