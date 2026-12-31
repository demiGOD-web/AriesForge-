import { ArrayMaxSize, ArrayUnique, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateAccessDto {
  /** One of the 15 job roles, or null to clear it. Checked against the list in count-access.ts. */
  @IsOptional() @IsString() @MaxLength(40) jobRole?: string | null;
  /** Warehouses, outlets and bakeries the person works in or manages. */
  @IsArray() @ArrayMaxSize(300) @ArrayUnique() @IsString({ each: true }) @MaxLength(40, { each: true }) warehouseIds!: string[];
}
