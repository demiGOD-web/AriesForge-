import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDateString, IsNumberString, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
class JournalLineDto {
  @IsString() accountId!: string;
  @IsOptional() @IsString() description?: string;
  @IsNumberString() debit!: string;
  @IsNumberString() credit!: string;
  @IsString() @Length(3, 3) currencyCode!: string;
}
export class CreateJournalDto {
  @IsString() branchId!: string;
  @IsDateString() transactionDate!: string;
  @IsString() @Length(2, 240) description!: string;
  @IsOptional() @IsString() reference?: string;
  @IsArray() @ArrayMinSize(2) @ValidateNested({ each: true }) @Type(() => JournalLineDto) lines!: JournalLineDto[];
}
