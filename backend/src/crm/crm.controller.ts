import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { ActivityDto, ActivityQueryDto, ConvertDto, LeadDto, LeadQueryDto, StageDto, TaskDto, TaskQueryDto, UpdateLeadDto, UpdateTaskDto } from './dto/crm.dto';
import { CrmService } from './crm.service';

/** Customer contact details and sales follow-up: owners, admins, managers and accountants. Floor staff do not see the customer list or leads. */
const TEAM: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.ACCOUNTANT];

@Controller('crm') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard) @Roles(...TEAM)
export class CrmController {
  constructor(private readonly crm: CrmService) {}
  @Get('pipeline') pipeline(@CurrentPrincipal() p: TenantPrincipal) { return this.crm.pipeline(p.tenantId); }
  @Get('watch') watch(@CurrentPrincipal() p: TenantPrincipal) { return this.crm.watch(p.tenantId); }
  @Get('customers/:id/overview') overview(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.crm.customerOverview(p.tenantId, id); }

  @Get('leads') leads(@CurrentPrincipal() p: TenantPrincipal, @Query() q: LeadQueryDto) { return this.crm.leads(p.tenantId, q); }
  @Post('leads') createLead(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: LeadDto) { return this.crm.createLead(p, dto); }
  @Get('leads/:id') lead(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.crm.getLead(p.tenantId, id); }
  @Patch('leads/:id') updateLead(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateLeadDto) { return this.crm.updateLead(p, id, dto); }
  @Post('leads/:id/stage') stage(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: StageDto) { return this.crm.moveStage(p, id, dto); }
  @Post('leads/:id/convert') convert(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ConvertDto) { return this.crm.convertLead(p, id, dto); }

  @Get('tasks') tasks(@CurrentPrincipal() p: TenantPrincipal, @Query() q: TaskQueryDto) { return this.crm.tasks(p.tenantId, q); }
  @Post('tasks') createTask(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: TaskDto) { return this.crm.createTask(p, dto); }
  @Patch('tasks/:id') updateTask(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateTaskDto) { return this.crm.updateTask(p, id, dto); }
  @Post('tasks/:id/complete') complete(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.crm.completeTask(p, id); }

  @Get('activities') activities(@CurrentPrincipal() p: TenantPrincipal, @Query() q: ActivityQueryDto) { return this.crm.activities(p.tenantId, q); }
  @Post('activities') log(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ActivityDto) { return this.crm.logActivity(p, dto); }
}
