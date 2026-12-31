import { IsDateString, IsNumberString, IsOptional, IsString, Length, MaxLength } from 'class-validator';
export class CreateExchangeRateDto {
 @IsString() @Length(3, 3) fromCurrencyCode!: string;
 @IsString() @Length(3, 3) toCurrencyCode!: string;
 @IsNumberString() rate!: string;
 @IsDateString() effectiveAt!: string;
 @IsOptional() @IsString() @MaxLength(100) source?: string;
}
