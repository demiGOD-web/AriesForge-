import { IsDateString, IsEnum, IsNumberString, IsOptional, IsString, Length } from 'class-validator';
import { StockMovementType } from '@prisma/client';

export class CreateStockMovementDto {
  @IsString() warehouseId!: string;
  @IsString() productId!: string;
  /** Required when the item has sizes; not allowed when it has none. */
  @IsOptional() @IsString() variantId?: string;
  @IsEnum(StockMovementType) movementType!: StockMovementType;
  @IsNumberString() quantity!: string;
  @IsOptional() @IsNumberString() unitCost?: string;
  @IsOptional() @IsString() reference?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsDateString() occurredAt?: string;
  /** Lot-tracked items. In: add to this existing lot. Out: take only from this lot (otherwise the earliest-expiring usable lots are used). */
  @IsOptional() @IsString() lotId?: string;
  /** Lot-tracked items, stock coming in as a new lot: the expiry date (defaults to the shelf life). */
  @IsOptional() @IsDateString() expiryAt?: string;
  @IsOptional() @IsString() @Length(1, 80) supplierLot?: string;
}
