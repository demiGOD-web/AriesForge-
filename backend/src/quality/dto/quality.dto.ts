import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';

const FREQ = ['PER_BATCH', 'PER_SHIFT', 'HOURLY', 'DAILY', 'PER_DELIVERY', 'WEEKLY', 'MONTHLY'];
const num = { maxDecimalPlaces: 6 } as const;
const T = () => Type(() => Number);

export class CcpPointDto {
  @IsString() @Length(1, 120) name!: string;
  @IsOptional() @IsString() @Length(1, 300) hazard?: string;
  @IsEnum(['TEMPERATURE', 'TIME', 'PH', 'AW', 'METAL', 'OTHER']) limitType!: string;
  @IsOptional() @T() @IsNumber(num) @Min(-1e9) @Max(1e9) limitMin?: number;
  @IsOptional() @T() @IsNumber(num) @Min(-1e9) @Max(1e9) limitMax?: number;
  @IsOptional() @IsString() @Length(1, 20) limitUnit?: string;
  @IsEnum(FREQ) frequency!: string;
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsOptional() @IsString() @Length(1, 40) monitorUserId?: string;
  @IsOptional() @IsString() @Length(1, 500) correctiveAction?: string;
}
export class UpdateCcpPointDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() @Length(1, 300) hazard?: string;
  @IsOptional() @T() @IsNumber(num) @Min(-1e9) @Max(1e9) limitMin?: number;
  @IsOptional() @T() @IsNumber(num) @Min(-1e9) @Max(1e9) limitMax?: number;
  @IsOptional() @IsString() @Length(1, 20) limitUnit?: string;
  @IsOptional() @IsEnum(FREQ) frequency?: string;
  @IsOptional() @IsString() @Length(1, 40) monitorUserId?: string;
  @IsOptional() @IsString() @Length(1, 500) correctiveAction?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class CcpCheckDto {
  @T() @IsNumber(num) @Min(-1e9) @Max(1e9) value!: number;
  /** A batch or production run number. */
  @IsOptional() @IsString() @Length(1, 64) batchRef?: string;
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
  /** Required when the reading is outside the limit. */
  @IsOptional() @IsString() @Length(1, 500) correctiveAction?: string;
  @IsOptional() @IsDateString() checkedAt?: string;
}
export class VerifyDto { @IsOptional() @IsString() @Length(1, 500) note?: string; }
export class ColdUnitDto {
  @IsString() @Length(1, 120) name!: string;
  @IsEnum(['CHILLER', 'FREEZER', 'BLAST_CHILLER', 'PROOFING_CABINET', 'DISPLAY_CASE', 'DELIVERY_VEHICLE', 'DRY_STORE']) kind!: string;
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(300) minC?: number;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(300) maxC?: number;
  @IsEnum(FREQ) frequency!: string;
}
export class UpdateColdUnitDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(300) minC?: number;
  @IsOptional() @T() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(300) maxC?: number;
  @IsOptional() @IsEnum(FREQ) frequency?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class TempReadingDto {
  @T() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-100) @Max(300) tempC!: number;
  /** Required when the reading is outside the unit's range. */
  @IsOptional() @IsString() @Length(1, 500) action?: string;
  @IsOptional() @IsDateString() loggedAt?: string;
}
export class ResolveDto { @IsString() @Length(2, 500) resolution!: string; }
export class InstrumentDto {
  @IsString() @Length(1, 120) name!: string;
  @IsEnum(['SCALE', 'THERMOMETER', 'PROBE_THERMOMETER', 'OVEN_THERMOMETER', 'PH_METER', 'MOISTURE_METER']) kind!: string;
  @IsOptional() @IsString() @Length(1, 64) serialNo?: string;
  @IsOptional() @IsString() @Length(1, 40) warehouseId?: string;
  @IsInt() @Min(1) @Max(3650) intervalDays!: number;
}
export class UpdateInstrumentDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() @Length(1, 64) serialNo?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3650) intervalDays?: number;
  @IsOptional() @IsEnum(['ACTIVE', 'OUT_OF_SERVICE', 'RETIRED']) status?: string;
}
export class CalibrationDto {
  @IsEnum(['PASS', 'FAIL']) result!: string;
  @IsOptional() @IsString() @Length(1, 64) certificateRef?: string;
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
  @IsOptional() @IsDateString() calibratedAt?: string;
}
export class ProductSpecDto {
  @IsString() @Length(1, 40) productId!: string;
  @IsOptional() @IsString() @Length(1, 40) variantId?: string;
  @T() @IsNumber(num) @Min(0.000001) @Max(1e9) declaredNetWeight!: number;
  @IsString() @Length(1, 8) unit!: string;
  @IsEnum(['ABS', 'PCT']) toleranceType!: string;
  @T() @IsNumber(num) @Min(0) @Max(1e9) toleranceValue!: number;
  @IsInt() @Min(1) @Max(1000) sampleSize!: number;
  @IsInt() @Min(0) @Max(1000) acceptNumber!: number;
  @IsOptional() @IsDateString() effectiveFrom?: string;
}
export class SpecQueryDto {
  @IsString() @Length(1, 40) productId!: string;
  @IsOptional() @IsString() @Length(1, 40) variantId?: string;
  /** For the weight check: the sampled weights, separated by commas. */
  @IsOptional() @IsString() @Length(1, 4000) weights?: string;
}
export class RangeQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}
