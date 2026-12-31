import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

const CLIENT_REF = /^[A-Za-z0-9._:-]{8,64}$/;
export class SetCreditLimitDto {
  /** The most the customer may owe on account, in the company's base currency. Send null to switch credit off for this customer. */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000_000) creditLimit?: number | null;
}
export class ReceivePaymentDto {
  @IsString() @Length(1, 40) customerId!: string;
  /** How the customer paid. Not ACCOUNT. */
  @IsEnum(['CASH', 'CARD', 'TRANSFER', 'MOBILE', 'OTHER']) method!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1_000_000_000_000) amount!: number;
  /** A short note such as a transfer number. Never a card number: those are refused. */
  @IsOptional() @IsString() @Length(1, 64) reference?: string;
  /** Defaults to now. Not in the future. */
  @IsOptional() @IsDateString() receivedAt?: string;
  /** Defaults to the company's first active branch. */
  @IsOptional() @IsString() @Length(1, 40) branchId?: string;
  /** Sending the same code again returns the payment already recorded instead of making another. */
  @IsOptional() @IsString() @Matches(CLIENT_REF, { message: 'clientRef must be 8 to 64 letters, digits or . _ : -' }) clientRef?: string;
}
export class VoidPaymentDto {
  @IsString() @Length(3, 500) reason!: string;
}
export class StatementQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
export class AgeingQueryDto {
  @IsOptional() @IsDateString() asOf?: string;
}
export class ListPaymentsDto {
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
