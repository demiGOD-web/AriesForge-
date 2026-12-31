import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export class CreateBankAccountDto {
  @IsString() @Length(2, 80) name!: string;
  @IsString() @Length(2, 80) bankName!: string;
  @IsOptional() @Matches(/^\d{4}$/) accountNumberLast4?: string;
  @IsString() @Length(1, 40) branchId!: string;
  /** The asset account that holds this bank's money in the books. Defaults to the account set for the BANK role. */
  @IsOptional() @IsString() @Length(1, 40) accountId?: string;
}
export class StatementLineDto {
  @Matches(DAY) date!: string;
  @IsString() @Length(1, 200) description!: string;
  /** Positive for money in, negative for money out. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) amount!: number;
  /** The bank's own id for the line, if its file has one. Importing the same file again is safe either way. */
  @IsOptional() @IsString() @Length(1, 100) externalId?: string;
}
export class ImportStatementDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => StatementLineDto) lines!: StatementLineDto[];
}
export class ListBankLinesDto {
  @IsOptional() @IsEnum(['UNMATCHED', 'MATCHED', 'RECONCILED', 'IGNORED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
export class MatchLineDto { @IsString() @Length(1, 40) journalEntryId!: string; }
export class BookLineDto {
  /** The other side of the entry: bank charges, interest received, and so on. */
  @IsString() @Length(1, 40) accountId!: string;
  @IsOptional() @IsString() @Length(2, 200) description?: string;
}
export class ReconcileQueryDto {
  @Matches(DAY) statementDate!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) statementBalance!: number;
  /** Ledger items dated before this day are the opening position and count as cleared. Defaults to the first statement line's day. */
  @IsOptional() @Matches(DAY) since?: string;
}
