import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';

const PRIORITY = ['LOW', 'NORMAL', 'HIGH'];

export class EquipmentDto {
  @IsString() @Length(1, 80) name!: string;
  @IsString() @Length(1, 40) type!: string;
  @IsString() @Length(1, 40) warehouseId!: string;
  @IsOptional() @IsString() @Length(1, 60) serial?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(3650) everyDays!: number;
  @IsOptional() @IsDateString() lastServiceOn?: string;
}
export class UpdateEquipmentDto {
  @IsOptional() @IsString() @Length(1, 80) name?: string;
  @IsOptional() @IsString() @Length(1, 40) type?: string;
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsOptional() @IsString() @Length(1, 60) serial?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650) everyDays?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class OpenJobDto {
  @IsString() @Length(1, 40) equipmentId!: string;
  @IsEnum(['PLANNED', 'BREAKDOWN']) kind!: string;
  @IsString() @Length(1, 120) title!: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @IsDateString() dueOn?: string;
  @IsOptional() @IsString() @Length(1, 1000) notes?: string;
}
export class BreakdownDto {
  @IsString() @Length(1, 40) equipmentId!: string;
  @IsString() @Length(1, 120) title!: string;
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @IsString() @Length(1, 1000) notes?: string;
}
export class UpdateJobDto {
  @IsOptional() @IsEnum(PRIORITY) priority?: string;
  @IsOptional() @IsDateString() dueOn?: string;
  @IsOptional() @IsString() @Length(1, 1000) notes?: string;
}
export class CompleteJobDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1e12) cost!: number;
  @IsOptional() @IsString() @Length(1, 1000) notes?: string;
}
export class CancelJobDto {
  @IsString() @Length(1, 200) reason!: string;
}
export class JobQueryDto {
  @IsOptional() @IsEnum(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']) status?: string;
  @IsOptional() @IsEnum(['PLANNED', 'BREAKDOWN']) kind?: string;
  @IsOptional() @IsString() @Length(1, 40) equipmentId?: string;
}
export class MaintRangeDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
