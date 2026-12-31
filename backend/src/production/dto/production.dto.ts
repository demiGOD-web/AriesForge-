import { ArrayMaxSize, IsArray, IsDateString, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

const QTY = { maxDecimalPlaces: 6 } as const;

export class SuggestDto {
  @IsString() productId!: string;
  @IsOptional() @IsString() variantId?: string;
  /** How much to make. Leave out for one batch. */
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0.000001) qty?: number;
}

export class RunLineDto {
  @IsString() materialId!: string;
  /** What was really used. */
  @Type(() => Number) @IsNumber(QTY) @Min(0) qty!: number;
}

export class CreateRunDto {
  /** The bakery (or other place) where the materials are used and the product is received. */
  @IsString() warehouseId!: string;
  @IsString() productId!: string;
  @IsOptional() @IsString() variantId?: string;
  /** How much was made. */
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) qtyOut!: number;
  /** What was used. Leave out to use the recipe scaled to the quantity made. */
  @IsOptional() @IsArray() @ArrayMaxSize(120) @ValidateNested({ each: true }) @Type(() => RunLineDto) lines?: RunLineDto[];
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
  @IsOptional() @IsDateString() producedAt?: string;
}

export class ListRunsDto {
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
