import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';

const num = { maxDecimalPlaces: 6 } as const;
const T = () => Type(() => Number);

export class VehicleDto {
  @IsString() @Length(1, 60) name!: string;
  @IsString() @Length(1, 16) plate!: string;
  @IsOptional() @T() @IsInt() @Min(1) @Max(1_000_000) capacity?: number;
  @IsOptional() @IsDateString() serviceDueOn?: string;
  @IsOptional() @IsDateString() insuranceExpiresOn?: string;
  @IsOptional() @IsDateString() licenceExpiresOn?: string;
}
export class UpdateVehicleDto {
  @IsOptional() @IsString() @Length(1, 60) name?: string;
  @IsOptional() @IsString() @Length(1, 16) plate?: string;
  @IsOptional() @T() @IsInt() @Min(1) @Max(1_000_000) capacity?: number;
  @IsOptional() @IsDateString() serviceDueOn?: string;
  @IsOptional() @IsDateString() insuranceExpiresOn?: string;
  @IsOptional() @IsDateString() licenceExpiresOn?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class RouteDto {
  @IsString() @Length(1, 60) name!: string;
  @IsString() @Length(1, 40) fromWarehouseId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsString({ each: true }) @Length(1, 40, { each: true }) stops!: string[];
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
  @IsOptional() @IsString() @Length(1, 40) driverId?: string;
}
export class UpdateRouteDto {
  @IsOptional() @IsString() @Length(1, 60) name?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsString({ each: true }) @Length(1, 40, { each: true }) stops?: string[];
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
  @IsOptional() @IsString() @Length(1, 40) driverId?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class StopDto {
  @IsString() @Length(1, 40) warehouseId!: string;
  /** The stock transfer carrying the goods to this stop. */
  @IsOptional() @IsString() @Length(1, 40) transferId?: string;
}
export class DeliveryDto {
  @IsOptional() @IsString() @Length(1, 40) routeId?: string;
  @IsOptional() @IsString() @Length(1, 40) fromWarehouseId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => StopDto) stops?: StopDto[];
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
  @IsOptional() @IsString() @Length(1, 40) driverId?: string;
  @IsOptional() @IsDateString() date?: string;
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
}
export class AssignDto {
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
  @IsOptional() @IsString() @Length(1, 40) driverId?: string;
  @IsOptional() @IsDateString() date?: string;
}
export class DecideStopDto {
  @IsEnum(['DELIVERED', 'FAILED']) outcome!: string;
  @IsOptional() @IsString() @Length(1, 100) receivedByName?: string;
  @IsOptional() @IsString() @Length(1, 200) failedReason?: string;
}
export class CancelDto {
  @IsString() @Length(1, 200) reason!: string;
}
export class FuelDto {
  @IsString() @Length(1, 40) vehicleId!: string;
  @T() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(100000) litres!: number;
  @T() @IsNumber(num) @Min(0) @Max(1e12) cost!: number;
  @T() @IsInt() @Min(0) @Max(10_000_000) odometer!: number;
  @IsOptional() @IsDateString() loggedOn?: string;
  @IsOptional() @IsIn(['cash', 'bank', 'owner']) paidWith?: string;
  @IsOptional() @IsString() @Length(1, 300) note?: string;
}
export class RejectFuelDto {
  @IsString() @Length(1, 200) reason!: string;
}
export class DeliveryQueryDto {
  @IsOptional() @IsEnum(['PLANNED', 'READY', 'OUT', 'COMPLETED', 'CANCELLED']) status?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
}
export class FuelQueryDto {
  @IsOptional() @IsEnum(['PENDING', 'APPROVED', 'REJECTED']) status?: string;
  @IsOptional() @IsString() @Length(1, 40) vehicleId?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
export class RangeDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
