import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsBoolean, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { TenantEdition, TenantStatus } from '@prisma/client';

export class ListTenantsDto {
  @IsOptional() @IsEnum(TenantStatus) status?: TenantStatus;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  /** 'only' lists deleted companies; leave out to hide them. */
  @IsOptional() @IsIn(['only']) deleted?: 'only';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) take?: number;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}

export class SuspendTenantDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}

export class ReactivateTenantDto {
  @IsOptional() @IsIn(['ACTIVE', 'TRIAL']) status?: 'ACTIVE' | 'TRIAL';
}

/** Every field is optional; send only what changes. `null` clears a date or a limit (open-ended / unlimited). */
export class UpdateLicenseDto {
  @IsOptional() @IsEnum(TenantEdition) edition?: TenantEdition;
  /** SUSPENDED is set through the suspend endpoint, which requires a reason. */
  @IsOptional() @IsIn(['TRIAL', 'ACTIVE', 'CANCELLED']) status?: 'TRIAL' | 'ACTIVE' | 'CANCELLED';
  @ValidateIf((_o, v) => v !== undefined && v !== null) @IsISO8601({ strict: true }) trialEndsAt?: string | null;
  @ValidateIf((_o, v) => v !== undefined && v !== null) @IsISO8601({ strict: true }) subscriptionEndsAt?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60) graceDays?: number;
  @ValidateIf((_o, v) => v !== undefined && v !== null) @Type(() => Number) @IsInt() @Min(1) @Max(100000) maxUsers?: number | null;
  @ValidateIf((_o, v) => v !== undefined && v !== null) @Type(() => Number) @IsInt() @Min(1) @Max(100000) maxBranches?: number | null;
  /** Free-text reason kept in the platform audit log (e.g. "paid 12 months, invoice 2041"). */
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class ListAuditDto {
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsString() @MaxLength(60) action?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
}

export class UpdateTenantAssistantDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000) monthlyMessages?: number | null;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class DeleteTenantDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  /** Must equal the company workspace name, so a click on the wrong company cannot delete it. */
  @IsString() @MaxLength(100) confirmSlug!: string;
}

export class SessionActionDto {
  @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}
