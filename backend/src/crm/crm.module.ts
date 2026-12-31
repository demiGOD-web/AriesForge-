import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';
@Module({ controllers: [CrmController], providers: [CrmService, RolesGuard] }) export class CrmModule {}
