import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { QualityController } from './quality.controller';
import { QualityService } from './quality.service';
@Module({ controllers: [QualityController], providers: [QualityService, RolesGuard] }) export class QualityModule {}
