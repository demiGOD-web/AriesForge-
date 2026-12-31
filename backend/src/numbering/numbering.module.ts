import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { DocumentNumberService } from './document-number.service';
import { NumberingController } from './numbering.controller';
import { NumberingService } from './numbering.service';

@Module({ controllers: [NumberingController], providers: [NumberingService, DocumentNumberService, RolesGuard], exports: [DocumentNumberService] })
export class NumberingModule {}
