import { IsString, Length } from 'class-validator';
export class ActivateCountryDto {
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @Length(3, 3) operatingCurrencyCode!: string;
}
