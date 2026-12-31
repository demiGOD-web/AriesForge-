import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantController } from './tenant.controller';
import { TenantService } from './tenant.service';
import { CompanyExportService } from './company-export.service';
@Module({ controllers: [TenantController], providers: [TenantService, CompanyExportService, RolesGuard] }) export class TenantModule {}
