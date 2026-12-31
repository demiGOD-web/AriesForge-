import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class ShiftDto {
  @IsString() @Length(1, 40) employeeId!: string;
  @IsString() @Length(1, 40) warehouseId!: string;
  @IsDateString() shiftDate!: string;
  /** Minutes after midnight on the shift date. */
  @Type(() => Number) @IsInt() @Min(0) @Max(1439) startMinute!: number;
  @Type(() => Number) @IsInt() @Min(30) @Max(960) durationMinutes!: number;
  @IsString() @Length(1, 30) label!: string;
}
export class BulkShiftsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({ each: true }) @Length(1, 40, { each: true }) employeeIds!: string[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(31) @IsDateString({}, { each: true }) dates!: string[];
  @IsString() @Length(1, 40) warehouseId!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1439) startMinute!: number;
  @Type(() => Number) @IsInt() @Min(30) @Max(960) durationMinutes!: number;
  @IsString() @Length(1, 30) label!: string;
}
export class UpdateShiftDto {
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsOptional() @IsDateString() shiftDate?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1439) startMinute?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(960) durationMinutes?: number;
  @IsOptional() @IsString() @Length(1, 30) label?: string;
}
export class AttendanceDto {
  @IsEnum(['PRESENT', 'LATE', 'ABSENT', 'ON_LEAVE']) status!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(960) lateMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(720) overtimeMinutes?: number;
  @IsOptional() @IsDateString() clockInAt?: string;
  @IsOptional() @IsDateString() clockOutAt?: string;
  @IsOptional() @IsString() @Length(1, 300) note?: string;
}
export class SubmitTimesheetDto {
  @IsString() @Length(1, 40) employeeId!: string;
  @IsDateString() periodStart!: string;
  @IsDateString() periodEnd!: string;
}
export class RejectTimesheetDto { @IsString() @Length(1, 200) reason!: string; }
export class RosterQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsOptional() @IsString() @Length(1, 40) employeeId?: string;
}
export class TimesheetQueryDto {
  @IsOptional() @IsEnum(['SUBMITTED', 'APPROVED', 'REJECTED']) status?: string;
  @IsOptional() @IsString() @Length(1, 40) employeeId?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
