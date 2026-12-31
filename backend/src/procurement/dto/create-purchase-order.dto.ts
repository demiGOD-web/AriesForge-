import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
class PurchaseOrderLineDto {
 @IsOptional() @IsString() productId?: string;
 /** Needed when the item has sizes. */
 @IsOptional() @IsString() variantId?: string;
 @IsString() @MaxLength(200) productName!: string;
 @IsOptional() @IsString() sku?: string;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1000000000) quantity!: number;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1000000000000) unitPrice!: number;
}
export class CreatePurchaseOrderDto {
 @IsString() branchId!: string;
 @IsString() supplierId!: string;
 /** Leave out to get the next number from the company's PO- series. */
 @IsOptional() @IsString() @MaxLength(64) orderNumber?: string;
 @IsString() currencyCode!: string;
 @IsOptional() @IsDateString() orderDate?: string;
 @IsOptional() @IsDateString() expectedDate?: string;
 @IsOptional() @IsString() notes?: string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => PurchaseOrderLineDto) items!: PurchaseOrderLineDto[];
}
