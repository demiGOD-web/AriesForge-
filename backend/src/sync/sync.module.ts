import { Module } from '@nestjs/common';
import { SyncAccessController } from './sync-access.controller';
import { SyncAccessService } from './sync-access.service';
import { SyncController } from './sync.controller';
import { SyncCountsController } from './sync-counts.controller';
import { SyncCountsService } from './sync-counts.service';
import { SyncPolicyController } from './sync-policy.controller';
import { SyncPolicyService } from './sync-policy.service';
import { SyncSheetsController } from './sync-sheets.controller';
import { SyncSheetsService } from './sync-sheets.service';
import { SyncService } from './sync.service';

@Module({
  controllers: [SyncController, SyncCountsController, SyncAccessController, SyncPolicyController, SyncSheetsController],
  providers: [SyncService, SyncCountsService, SyncAccessService, SyncPolicyService, SyncSheetsService],
})
export class SyncModule {}
