import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { PaymentMethod, ReturnDisposition } from '@prisma/client';

const CLIENT_REF = /^[A-Za-z0-9._:-]{8,64}$/;

export class SaleLineDto {
 @IsString() productId!: string;
 /** Needed when the item has sizes. */
 @IsOptional() @IsString() variantId?: string;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1_000_000) quantity!: number;
 /** Managers and above only: a price other than the catalogue price. */
 @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000) unitPrice?: number;
 /** Managers and above only: percent off this line, 0 to 100, up to two decimals. */
 @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) discountPercent?: number;
 /** Overrides the item's tax code for this line. */
 @IsOptional() @IsString() @Length(1, 20) taxCode?: string;
}

export class SalePaymentDto {
 @IsEnum(PaymentMethod) method!: PaymentMethod;
 /** What the customer hands over (cash) or the exact amount charged (everything else). */
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1_000_000_000) amount!: number;
 /** A short note such as the terminal receipt number. Never a card number: those are refused. */
 @IsOptional() @IsString() @Length(1, 64) reference?: string;
}

export class CreateSaleDto {
 @IsString() sessionId!: string;
 /** A unique code made by the till for this sale. Sending the same code again returns the sale already recorded instead of making another. */
 @IsOptional() @IsString() @Matches(CLIENT_REF, { message: 'clientRef must be 8 to 64 letters, digits or . _ : -' }) clientRef?: string;
 @IsOptional() @IsString() customerId?: string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SaleLineDto) lines!: SaleLineDto[];
 @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => SalePaymentDto) payments!: SalePaymentDto[];
 @IsOptional() @IsString() @Length(1, 500) notes?: string;
}

export class ListSalesDto {
 @IsOptional() @IsString() sessionId?: string;
 @IsOptional() @IsString() customerId?: string;
 @IsOptional() @IsDateString() from?: string;
 @IsOptional() @IsDateString() to?: string;
 @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
 @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}

export class ReturnLineDto {
 /** The sale line (its id) being brought back. */
 @IsString() saleLineId!: string;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1_000_000) quantity!: number;
 /** RESTOCK puts it back on the shelf; WASTE writes it off. */
 @IsEnum(ReturnDisposition) disposition!: ReturnDisposition;
 /** Items that track lots: the expiry date of the goods put back (required for RESTOCK of such items). */
 @IsOptional() @IsDateString() expiryAt?: string;
}

export class CreateReturnDto {
 @IsString() saleId!: string;
 /** The open till session that pays the refund out. */
 @IsString() sessionId!: string;
 @IsOptional() @IsString() @Matches(CLIENT_REF, { message: 'clientRef must be 8 to 64 letters, digits or . _ : -' }) clientRef?: string;
 @IsString() @Length(1, 500) reason!: string;
 @IsEnum(PaymentMethod) refundMethod!: PaymentMethod;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines!: ReturnLineDto[];
}

export class ListReturnsDto {
 @IsOptional() @IsString() saleId?: string;
 @IsOptional() @IsString() sessionId?: string;
 @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
 @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
