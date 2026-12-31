import { IsEnum, IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { LotQuality } from '@prisma/client';

export const LOT_STATUSES = ['usable', 'expired', 'held', 'all'] as const;

export class ListLotsDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @IsString() productId?: string;
  /** Only lots that came from this supplier (its code, as shown on the lot). */
  @IsOptional() @IsString() @Length(1, 80) supplierRef?: string;
  /** usable = released and in date, expired, held = on hold or rejected, all (default). */
  @IsOptional() @IsIn(LOT_STATUSES as unknown as string[]) status?: (typeof LOT_STATUSES)[number];
  /** Only lots that expire within this many days (and are not expired yet). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) expiringInDays?: number;
  /** Lots with nothing left are hidden unless this is "true". */
  @IsOptional() @IsIn(['true', 'false']) includeEmpty?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}

export class SetQualityDto {
  @IsEnum(LotQuality) quality!: LotQuality;
  /** Required when putting a lot on hold or rejecting it. */
  @IsOptional() @IsString() @Length(1, 500) note?: string;
}
