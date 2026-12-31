import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { CalibrationDto, CcpCheckDto, CcpPointDto, ColdUnitDto, InstrumentDto, ProductSpecDto, RangeQueryDto, ResolveDto, SpecQueryDto, TempReadingDto, UpdateCcpPointDto, UpdateColdUnitDto, UpdateInstrumentDto, VerifyDto } from './dto/quality.dto';
import { QualityService } from './quality.service';

/** Owners, admins and managers set up the registers, verify failures and calibrate; everyone on the floor records readings and checks and can read. */
const SETUP: UserRole[] = [UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER];
const ALL: UserRole[] = [...SETUP, UserRole.ACCOUNTANT, UserRole.STAFF];

@Controller('quality') @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class QualityController {
  constructor(private readonly q: QualityService) {}
  @Get('attention') @Roles(...SETUP) attention(@CurrentPrincipal() p: TenantPrincipal) { return this.q.attention(p.tenantId); }

  @Get('ccp-points') @Roles(...ALL) ccpPoints(@CurrentPrincipal() p: TenantPrincipal) { return this.q.ccpPoints(p.tenantId); }
  @Post('ccp-points') @Roles(...SETUP) createCcp(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: CcpPointDto) { return this.q.createCcpPoint(p, dto); }
  @Patch('ccp-points/:id') @Roles(...SETUP) updateCcp(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateCcpPointDto) { return this.q.updateCcpPoint(p, id, dto); }
  @Get('ccp-points/:id/checks') @Roles(...ALL) ccpChecks(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query() r: RangeQueryDto) { return this.q.ccpChecks(p.tenantId, id, r); }
  @Post('ccp-points/:id/checks') @Roles(...ALL) recordCheck(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CcpCheckDto) { return this.q.recordCcpCheck(p, id, dto); }
  @Post('ccp-checks/:id/verify') @Roles(...SETUP) verify(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: VerifyDto) { return this.q.verifyCcpCheck(p, id, dto.note); }

  @Get('cold-units') @Roles(...ALL) coldUnits(@CurrentPrincipal() p: TenantPrincipal) { return this.q.coldUnits(p.tenantId); }
  @Post('cold-units') @Roles(...SETUP) createUnit(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ColdUnitDto) { return this.q.createColdUnit(p, dto); }
  @Patch('cold-units/:id') @Roles(...SETUP) updateUnit(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateColdUnitDto) { return this.q.updateColdUnit(p, id, dto); }
  @Get('cold-units/:id/logs') @Roles(...ALL) logs(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Query() r: RangeQueryDto) { return this.q.unitLogs(p.tenantId, id, r); }
  @Post('cold-units/:id/logs') @Roles(...ALL) reading(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: TempReadingDto) { return this.q.recordTempReading(p, id, dto); }
  @Post('temp-logs/:id/resolve') @Roles(...SETUP) resolve(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: ResolveDto) { return this.q.resolveExcursion(p, id, dto.resolution); }

  @Get('instruments') @Roles(...ALL) instruments(@CurrentPrincipal() p: TenantPrincipal) { return this.q.instruments(p.tenantId); }
  @Post('instruments') @Roles(...SETUP) createInstrument(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: InstrumentDto) { return this.q.createInstrument(p, dto); }
  @Patch('instruments/:id') @Roles(...SETUP) updateInstrument(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: UpdateInstrumentDto) { return this.q.updateInstrument(p, id, dto); }
  @Get('instruments/:id/calibrations') @Roles(...ALL) calibrations(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string) { return this.q.calibrations(p.tenantId, id); }
  @Post('instruments/:id/calibrations') @Roles(...SETUP) calibrate(@CurrentPrincipal() p: TenantPrincipal, @Param('id') id: string, @Body() dto: CalibrationDto) { return this.q.recordCalibration(p, id, dto); }

  @Get('specs') @Roles(...ALL) specs(@CurrentPrincipal() p: TenantPrincipal, @Query('productId') productId?: string) { return this.q.specs(p.tenantId, productId); }
  @Post('specs') @Roles(...SETUP) createSpec(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ProductSpecDto) { return this.q.createProductSpec(p, dto); }
  @Get('specs/current') @Roles(...ALL) current(@CurrentPrincipal() p: TenantPrincipal, @Query() q: SpecQueryDto) { return this.q.currentSpecFor(p.tenantId, q); }
  @Get('specs/check-weights') @Roles(...ALL) check(@CurrentPrincipal() p: TenantPrincipal, @Query() q: SpecQueryDto) { return this.q.checkWeights(p.tenantId, q); }
}
