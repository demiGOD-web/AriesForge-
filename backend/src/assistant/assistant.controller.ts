import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AssistantChatDto } from './dto/assistant.dto';
import { AssistantService } from './assistant.service';
import { AssistantRateLimitGuard } from './assistant-rate-limit.guard';
import { AssistantProposalsService } from './proposals.service';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
@Controller('assistant')
@UseGuards(JwtAuthGuard,TenantGuard,RolesGuard)
export class AssistantController {
 constructor(private readonly assistant:AssistantService, private readonly proposals:AssistantProposalsService){}
 @Get('status') status(@CurrentPrincipal() p:TenantPrincipal){return this.assistant.status(p);}
 @Get('journal-proposals') @Roles(UserRole.OWNER,UserRole.ADMIN,UserRole.ACCOUNTANT) proposalsList(@CurrentPrincipal() p:TenantPrincipal){return this.proposals.list(p);}
 @Post('journal-proposals/:id/approve') @Roles(UserRole.OWNER,UserRole.ADMIN,UserRole.ACCOUNTANT) approveProposal(@CurrentPrincipal() p:TenantPrincipal,@Param('id') id:string){return this.proposals.approve(p,id);}
 @Post('journal-proposals/:id/reject') @Roles(UserRole.OWNER,UserRole.ADMIN,UserRole.ACCOUNTANT) rejectProposal(@CurrentPrincipal() p:TenantPrincipal,@Param('id') id:string){return this.proposals.reject(p,id);}
 @Post('chat') @Throttle({default:{limit:60,ttl:60000}}) @UseGuards(AssistantRateLimitGuard) chat(@CurrentPrincipal() p:TenantPrincipal,@Body() dto:AssistantChatDto){return this.assistant.chat(p,dto.messages);}
}
