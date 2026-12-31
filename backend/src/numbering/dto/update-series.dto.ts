import { IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { PREFIX_PATTERN } from '../document-keys';

export class UpdateSeriesDto {
  @IsOptional() @IsString() @Matches(PREFIX_PATTERN, { message: 'Prefix: 1 to 12 capital letters, digits or hyphens' }) prefix?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10) padding?: number;
  /** Raise the next number, for example to carry on from a legacy system. It can never be lowered. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2_000_000_000) nextValue?: number;
}
