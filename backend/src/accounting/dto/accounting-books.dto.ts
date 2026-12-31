import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export class SetMappingDto { @IsString() @Length(1, 40) accountId!: string; }
export class SetLockDto {
  /** The last day that is closed, as YYYY-MM-DD. Leave out to open every period again (owners only). */
  @IsOptional() @Matches(DAY) lockedThrough?: string;
  @IsString() @Length(3, 300) reason!: string;
}
export class RunPostingsDto { @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number; }
export class ReverseJournalDto {
  @IsString() @Length(3, 300) reason!: string;
  /** Defaults to today. Must fall in an open period. */
  @IsOptional() @Matches(DAY) date?: string;
}
export class CloseYearDto {
  @Matches(DAY) from!: string;
  @Matches(DAY) to!: string;
  /** The branch the closing entry is recorded under. The balances closed are the whole company's. */
  @IsString() @Length(1, 40) branchId!: string;
}
export class ReportQueryDto {
  @IsOptional() @Matches(DAY) from?: string;
  @IsOptional() @Matches(DAY) to?: string;
  @IsOptional() @Matches(DAY) asOf?: string;
  @IsOptional() @IsString() @Length(1, 40) branchId?: string;
}
