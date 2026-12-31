import { Module } from '@nestjs/common';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantHelpService } from './help.service';
import { AssistantRateLimitGuard } from './assistant-rate-limit.guard';
import { AssistantProposalsService } from './proposals.service';
import { AccountingModule } from '../accounting/accounting.module';
@Module({imports:[AccountingModule],controllers:[AssistantController],providers:[AssistantService,AssistantHelpService,AssistantRateLimitGuard,AssistantProposalsService]})
export class AssistantModule {}
