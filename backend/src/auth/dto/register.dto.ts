import { IsEmail, IsOptional, IsString, Length, Matches, MinLength } from 'class-validator';

export class RegisterDto {
  @IsString() @Length(2, 120) companyName!: string;
  @IsString() @Length(3, 60) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) tenantSlug!: string;
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @Length(3, 3) baseCurrencyCode!: string;
  @IsOptional() @IsString() @Length(3, 3) operatingCurrencyCode?: string;
  @IsString() @Length(2, 80) branchName!: string;
  @IsOptional() @IsString() @Length(1, 80) timeZone?: string;
  @IsEmail() email!: string;
  @IsString() @MinLength(10) @Length(10, 128) password!: string;
  @IsString() @Length(1, 80) firstName!: string;
  @IsString() @Length(1, 80) lastName!: string;
}
