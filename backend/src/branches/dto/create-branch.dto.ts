import { IsOptional, IsString, Length } from 'class-validator';
export class CreateBranchDto {
  @IsString() @Length(2, 100) name!: string;
  @IsString() @Length(2, 20) code!: string;
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @Length(3, 3) operatingCurrencyCode!: string;
  @IsOptional() @IsString() @Length(1, 160) address?: string;
  @IsOptional() @IsString() @Length(1, 100) city?: string;
  @IsOptional() @IsString() @Length(1, 20) postalCode?: string;
  @IsOptional() @IsString() @Length(1, 80) timeZone?: string;
}
