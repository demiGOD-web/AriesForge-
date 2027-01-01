import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
export class CreateSupplierDto {
 @IsString() @MaxLength(180) name!: string;
 @IsOptional() @IsEmail() email?: string;
 @IsOptional() @IsString() phone?: string;
 @IsOptional() @IsString() taxNumber?: string;
 @IsOptional() @IsString() countryCode?: string;
 @IsOptional() @IsString() address?: string;
 /** Days from the bill date until payment is due. */
 @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365) paymentTermsDays?: number;
 /** True when this supplier legitimately reuses printed batch codes for different deliveries. */
 @IsOptional() @IsBoolean() reusesBatchCodes?: boolean;
}
