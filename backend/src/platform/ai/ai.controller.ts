import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Admin } from '../platform-admin.decorator';
import { PlatformPrincipal } from '../platform-secret';
import { PlatformJwtGuard, PlatformNetworkGuard } from '../platform.guards';
import { PlatformAiProposalsService } from './ai-proposals.service';
import { PlatformAiService } from './ai.service';
import { AiChatDto, ListProposalsDto } from './dto/ai.dto';

/** Admin assistant API (/api/platform/ai/*). Same login, token and network rules as the rest of the console. */
@Controller('platform/ai')
@UseGuards(PlatformNetworkGuard, PlatformJwtGuard)
export class PlatformAiController {
  constructor(private readonly ai: PlatformAiService, private readonly proposals: PlatformAiProposalsService) {}

  @Get('status')
  status(@Admin() a: PlatformPrincipal) { return this.ai.status(a.adminId); }

  @Post('chat') @Throttle({ default: { limit: 12, ttl: 60_000 } })
  chat(@Admin() a: PlatformPrincipal, @Body() dto: AiChatDto) { return this.ai.chat(a.adminId, dto.messages); }

  @Get('proposals')
  list(@Admin() a: PlatformPrincipal, @Query() q: ListProposalsDto) { return this.proposals.list(a.adminId, q.status, q.take); }

  @Post('proposals/:id/approve')
  approve(@Admin() a: PlatformPrincipal, @Param('id') id: string) { return this.proposals.approve(a.adminId, id); }

  @Post('proposals/:id/reject')
  reject(@Admin() a: PlatformPrincipal, @Param('id') id: string) { return this.proposals.reject(a.adminId, id); }
}
