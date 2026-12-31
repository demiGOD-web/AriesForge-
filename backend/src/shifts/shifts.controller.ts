import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { AttendanceDto, BulkShiftsDto, RejectTimesheetDto, RosterQueryDto, ShiftDto, SubmitTimesheetDto, TimesheetQueryDto, UpdateShiftDto } from './dto/shifts.dto';
import { ShiftsService } from './shifts.service';

/**
 * Owners, admins and managers plan the roster, mark attendance and decide timesheets. Accountants read (payroll uses approved timesheets).
 * Floor staff have no access: their records are about people, and a staff sign-in is not linked to a staff record.
 */
const SETUP: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
const REVIEW: UserRole[] = [...SETUP, UserRole.ACCOUNTANT];

@Controller('shifts') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class ShiftsController {
  constructor(private readonly shifts: ShiftsService) {}
  @Get('staff') @Roles(...REVIEW) staff(@CurrentPrincipal() p: TenantPrincipal) { return this.shifts.staff(p.tenantId); }
  @Get('attention') @Roles(...SETUP) attention(@CurrentPrincipal() p: TenantPrincipal) { return this.shifts.attention(p.tenantId); }
  @Get('attendance') @Roles(...REVIEW) attendance(@CurrentPrincipal() p: TenantPrincipal, @Query() q: RosterQueryDto) { return this.shifts.attendance(p.tenantId, q); }

  @Get('roster') @Roles(...REVIEW) roster(@CurrentPrincipal() p: TenantPrincipal, @Query() q: RosterQueryDto) { return this.shifts.roster(p.tenantId, q); }
  @Post('roster') @Roles(...SETUP) createShift(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ShiftDto) { return this.shifts.createShift(p, dto); }
  @Post('roster/bulk') @Roles(...SETUP) createShifts(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: BulkShiftsDto) { return this.shifts.createShifts(p, dto); }
  @Patch('roster/:id') @Roles(...SETUP) updateShift(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateShiftDto) { return this.shifts.updateShift(p, id, dto); }
  @Delete('roster/:id') @Roles(...SETUP) removeShift(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.shifts.removeShift(p, id); }
  @Post('roster/:id/attendance') @Roles(...SETUP) mark(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: AttendanceDto) { return this.shifts.markAttendance(p, id, dto); }

  @Get('timesheets') @Roles(...REVIEW) timesheets(@CurrentPrincipal() p: TenantPrincipal, @Query() q: TimesheetQueryDto) { return this.shifts.timesheets(p.tenantId, q); }
  @Post('timesheets') @Roles(...SETUP) submit(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: SubmitTimesheetDto) { return this.shifts.submitTimesheet(p, dto); }
  @Get('timesheets/:id') @Roles(...REVIEW) timesheet(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.shifts.getTimesheet(p.tenantId, id); }
  @Post('timesheets/:id/approve') @Roles(...SETUP) approve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.shifts.approveTimesheet(p, id); }
  @Post('timesheets/:id/reject') @Roles(...SETUP) reject(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: RejectTimesheetDto) { return this.shifts.rejectTimesheet(p, id, dto); }
}
