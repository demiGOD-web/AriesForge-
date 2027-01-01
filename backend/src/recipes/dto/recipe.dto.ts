import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsBooleanString, IsEnum, IsNumber, IsOptional, IsString, Length, Matches, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { RecipeKind } from '@prisma/client';

const QTY = { maxDecimalPlaces: 6 } as const;

export class RecipeLineDto {
  /** A raw material (an item of kind MATERIAL). Exactly one of materialId and componentId. */
  @IsOptional() @IsString() materialId?: string;
  /** A sub-recipe such as icing or batter. */
  @IsOptional() @IsString() componentId?: string;
  /** Material lines: in the material's unit. Sub-recipe lines: in the sub-recipe's unit. */
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) qty!: number;
}

export class CreateRecipeDto {
  /** PRODUCT (default) is the recipe of a finished product. SUB_RECIPE is a reusable part. */
  @IsOptional() @IsEnum(RecipeKind) kind?: RecipeKind;
  @IsOptional() @IsString() productId?: string;
  /** Leave out for the base recipe that applies to every size without a recipe of its own. */
  @IsOptional() @IsString() variantId?: string;
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z][A-Za-z0-9 ./%-]{0,15}$/, { message: 'Unit: up to 16 characters, starting with a letter' }) unit?: string;
  /** How much one batch makes. */
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) batchQty!: number;
  /** Cost per batch that is not a material (gas, labour). */
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0) otherCost?: number;
  @IsOptional() @IsString() @Length(1, 2000) notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => RecipeLineDto) lines!: RecipeLineDto[];
}

export class UpdateRecipeDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z][A-Za-z0-9 ./%-]{0,15}$/) unit?: string;
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0.000001) batchQty?: number;
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0) otherCost?: number;
  /** An empty string clears the notes. */
  @IsOptional() @IsString() @Length(0, 2000) notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** When sent, replaces all lines in the same transaction as the other changes. */
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => RecipeLineDto) lines?: RecipeLineDto[];
}

export class ReplaceLinesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => RecipeLineDto) lines!: RecipeLineDto[];
}

export class ListRecipesDto {
  @IsOptional() @IsEnum(RecipeKind) kind?: RecipeKind;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsBooleanString() includeInactive?: string;
}
