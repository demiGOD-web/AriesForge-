import { IsBoolean, IsIn, IsNumberString, IsOptional, IsString, Length } from 'class-validator';

export const REASONS = ['Burnt', 'Underweight', 'Misshapen', 'Contaminated', 'Expired', 'Damaged pack', 'Other'];

export class RaiseRejectionDto {
  @IsString() @Length(1, 40) warehouseId!: string;
  @IsString() @Length(1, 40) productId!: string;
  @IsOptional() @IsString() @Length(1, 40) variantId?: string;
  @IsNumberString() quantity!: string;
  @IsIn(REASONS) reason!: string;
  @IsOptional() @IsString() @Length(0, 300) note?: string;
}
export class DecideRejectionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @Length(0, 300) note?: string;
}
