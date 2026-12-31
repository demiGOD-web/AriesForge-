import { ArrayMaxSize, ArrayUnique, IsArray, IsDateString, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateSheetDto {
  @IsString() @MaxLength(40) warehouseId!: string;
  @IsString() @MinLength(3) @MaxLength(80) title!: string;
  /** The day the count must be finished. */
  @IsDateString() dueDate!: string;
  /** The person who must count (a user id). Leave out to let anyone at the place count. */
  @IsOptional() @IsString() @MaxLength(40) assignedTo?: string;
  /** Products to count. Leave out to use the products that have stock movements at this place. */
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ArrayUnique() @IsString({ each: true }) @MaxLength(40, { each: true }) productIds?: string[];
}
