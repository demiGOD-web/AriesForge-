import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class CreateSupplierBillDto {
  @IsString() @Length(1, 40) supplierId!: string;
  /** Optional: ties the bill to an order, which then shows it in the three-way match. */
  @IsOptional() @IsString() @Length(1, 40) purchaseOrderId?: string;
  /** The number printed on the supplier's invoice. */
  @IsString() @Length(1, 80) invoiceNumber!: string;
  @IsOptional() @IsString() @Length(1, 80) supplierReference?: string;
  @IsDateString() invoiceDate!: string;
  @IsOptional() @IsDateString() dueDate?: string;
  /** Defaults to the order's currency, or the company's base currency. */
  @IsOptional() @IsString() @Length(3, 3) currencyCode?: string;
  /** Before tax. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) subtotal!: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) taxAmount?: number;
}
export class PaySupplierBillDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) amount!: number;
  /** The bank's reference for the payment. Unique in the company, so a payment cannot be entered twice. */
  @IsString() @Length(3, 80) paymentReference!: string;
  @IsOptional() @IsDateString() paymentDate?: string;
}
export class ListSupplierBillsDto {
  @IsOptional() @IsEnum(['DRAFT', 'APPROVED', 'PARTIALLY_PAID', 'PAID', 'VOID']) status?: string;
  @IsOptional() @IsString() @Length(1, 40) supplierId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
export class VoidBillDto { @IsString() @Length(3, 300) reason!: string; }
