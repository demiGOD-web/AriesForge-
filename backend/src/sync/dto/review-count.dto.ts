import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ApproveCountDto {
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

export class RejectCountDto {
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

export class RecountDto {
  /** Says what to check. The person who counted sees it. */
  @IsString() @MinLength(3) @MaxLength(200) note!: string;
}
