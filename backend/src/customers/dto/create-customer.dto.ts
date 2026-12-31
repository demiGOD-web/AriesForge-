import { IsEmail, IsOptional, IsString, Length } from 'class-validator';
export class CreateCustomerDto {
  @IsString() @Length(1, 180) name!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @Length(3, 40) phone?: string;
  @IsOptional() @IsString() @Length(1, 240) address?: string;
  @IsOptional() @IsString() @Length(1, 100) city?: string;
  @IsOptional() @IsString() @Length(1, 20) postalCode?: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
  @IsOptional() @IsString() @Length(1, 80) taxNumber?: string;
}
