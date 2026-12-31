import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
@Module({ controllers: [InvoicesController], providers: [InvoicesService, RolesGuard] }) export class InvoicesModule {}
