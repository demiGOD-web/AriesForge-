import { IsEnum, IsOptional, IsString, Length, Matches } from 'class-validator';
import { AccountType } from '@prisma/client';
export class CreateAccountDto {
  @IsString() @Length(1, 24) @Matches(/^[A-Za-z0-9._-]+$/) code!: string;
  @IsString() @Length(2, 120) name!: string;
  @IsEnum(AccountType) type!: AccountType;
  @IsOptional() @IsString() @Length(3, 3) currencyCode?: string;
}
