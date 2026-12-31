import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { PurchaseOrderStatus } from '@prisma/client';

export class ReceiveLineDto {
 /** The purchase order line (its id), not the product. */
 @IsString() itemId!: string;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) quantity!: number;
 /** Lot-tracked items: expiry date of this delivery (defaults to the item's shelf life). */
 @IsOptional() @IsDateString() expiryAt?: string;
 /** The supplier's own batch or lot code, as printed on the delivery. */
 @IsOptional() @IsString() @Length(1, 80) supplierLot?: string;
}

export class ReceiveGoodsDto {
 @IsString() warehouseId!: string;
 /** Lines left out: everything still outstanding is received in full. */
 @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) lines?: ReceiveLineDto[];
 /** The supplier's delivery note or waybill number. */
 @IsOptional() @IsString() @Length(1, 80) deliveryNote?: string;
 @IsOptional() @IsString() @Length(1, 500) notes?: string;
 @IsOptional() @IsDateString() receivedAt?: string;
}

export class ReasonDto {
 @IsString() @Length(1, 500) reason!: string;
}

export class ListPurchaseOrdersDto {
 @IsOptional() @IsEnum(PurchaseOrderStatus) status?: PurchaseOrderStatus;
 @IsOptional() @IsString() supplierId?: string;
 @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
 @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
