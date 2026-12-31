import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEmail, IsEnum, IsIn, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export const SEGMENTS = ['Retail', 'Wholesale', 'Distributor', 'Corporate', 'Walk-in', 'VIP', 'Other'];
export const SOURCES = ['Walk-in', 'Referral', 'Website', 'Social media', 'Phone', 'Event', 'Tender', 'Other'];
const PRIORITY = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];
const KINDS = ['CALL', 'EMAIL', 'MEETING', 'VISIT', 'QUOTATION_SENT', 'COMPLAINT', 'ORDER_DISCUSSION', 'NOTE', 'OTHER'];
const T = () => Type(() => Number);

export class LeadDto {
  @IsString() @Length(1, 180) name!: string;
  @IsOptional() @IsString() @Length(1, 180) company?: string;
  @IsOptional() @IsString() @Length(1, 40) phone?: string;
  @IsOptional() @IsEmail() @Length(1, 254) email?: string;
  @IsOptional() @IsIn(SEGMENTS) segment?: string;
  @IsOptional() @IsIn(SOURCES) source?: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1e12) value?: number;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
  @IsOptional() @IsString() @Length(1, 2000) notes?: string;
  @IsOptional() @IsDateString() nextAt?: string;
  /** Save the lead although someone with the same email, phone or name is already on file. */
  @IsOptional() @IsBoolean() allowDuplicate?: boolean;
}
export class UpdateLeadDto {
  @IsOptional() @IsString() @Length(1, 180) name?: string;
  @IsOptional() @IsString() @Length(1, 180) company?: string;
  @IsOptional() @IsString() @Length(1, 40) phone?: string;
  @IsOptional() @IsEmail() @Length(1, 254) email?: string;
  @IsOptional() @IsIn(SEGMENTS) segment?: string;
  @IsOptional() @IsIn(SOURCES) source?: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1e12) value?: number;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
  @IsOptional() @IsString() @Length(1, 2000) notes?: string;
  @IsOptional() @IsDateString() nextAt?: string;
}
export class StageDto {
  @IsEnum(['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'LOST']) stage!: string;
  @IsOptional() @IsString() @Length(1, 200) lostReason?: string;
}
export class ConvertDto {
  /** Link to a customer already on file instead of creating a new one. */
  @IsOptional() @IsString() @Length(1, 40) customerId?: string;
  /** Create a new customer although one with the same email, phone or name exists. */
  @IsOptional() @IsBoolean() createAnyway?: boolean;
}
export class TaskDto {
  @IsString() @Length(1, 200) title!: string;
  @IsEnum(['LEAD', 'CUSTOMER']) entityType!: string;
  @IsString() @Length(1, 40) entityId!: string;
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
}
export class UpdateTaskDto {
  @IsOptional() @IsString() @Length(1, 200) title?: string;
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
}
export class ActivityDto {
  @IsEnum(['LEAD', 'CUSTOMER']) entityType!: string;
  @IsString() @Length(1, 40) entityId!: string;
  @IsEnum(KINDS) kind!: string;
  @IsString() @Length(1, 1000) note!: string;
  @IsOptional() @IsDateString() at?: string;
}
export class LeadQueryDto {
  @IsOptional() @IsEnum(['NEW', 'CONTACTED', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST']) stage?: string;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
  @IsOptional() @IsString() @Length(1, 100) q?: string;
}
export class TaskQueryDto {
  @IsOptional() @IsEnum(['OPEN', 'DONE']) status?: string;
  @IsOptional() @IsString() @Length(1, 40) ownerId?: string;
  @IsOptional() @IsEnum(['LEAD', 'CUSTOMER']) entityType?: string;
  @IsOptional() @IsString() @Length(1, 40) entityId?: string;
}
export class ActivityQueryDto {
  @IsEnum(['LEAD', 'CUSTOMER']) entityType!: string;
  @IsString() @Length(1, 40) entityId!: string;
}
