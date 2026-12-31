import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { TaxType } from '@prisma/client';

export class CreateTaxRateDto {
 /** Two-letter country code of a country the company works in. */
 @IsString() @Length(2, 2) countryCode!: string;
 @IsString() @Length(1, 80) name!: string;
 /** The code items refer to (Product.salesTaxCode), for example VAT-STD or ZERO. */
 @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/) taxCode!: string;
 @IsEnum(TaxType) taxType!: TaxType;
 /** In percent: 7.5 means 7.5 percent. Zero is allowed (zero-rated or exempt goods). */
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 8 }) @Min(0) @Max(100) ratePercent!: number;
 @IsDateString() effectiveFrom!: string;
 @IsOptional() @IsDateString() effectiveTo?: string;
}

export class UpdateTaxRateDto {
 @IsOptional() @IsString() @Length(1, 80) name?: string;
 @IsOptional() @IsBoolean() isActive?: boolean;
 /** End date of the rate. A rate is never edited: to change it, end this one and add a new one. */
 @IsOptional() @IsDateString() effectiveTo?: string;
}
