import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ItemKind } from '@prisma/client';
import { CreateVariantDto } from './create-variant.dto';

/** Units are free text for now (kg, g, L, pcs, tray ...). A managed unit list comes with recipes. */
export const UNIT_PATTERN = /^[A-Za-z][A-Za-z0-9 ./%-]{0,15}$/;

export class CreateProductDto {
  /** The item code. Leave it out and the server issues the next MAT-/PRD- number for the company. */
  @IsOptional() @IsString() @Length(1, 80) sku?: string;
  @IsString() @Length(1, 180) name!: string;
  @IsOptional() @IsString() @Length(1, 2000) description?: string;
  /** MATERIAL = bought and consumed. PRODUCT = made and sold (default). Cannot be changed later. */
  @IsOptional() @IsEnum(ItemKind) kind?: ItemKind;
  @IsOptional() @IsString() @Matches(UNIT_PATTERN, { message: 'Unit: up to 16 characters, starting with a letter' }) unit?: string;
  @IsOptional() @IsString() @Length(1, 60) category?: string;
  @IsOptional() @IsString() @Length(1, 40) wing?: string;
  @IsOptional() @IsString() @Length(1, 64) barcode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) shelfLifeDays?: number;
  /** Track every unit in a lot with an expiry date; issues take the earliest-expiring lot first. Can only be changed while the item has no stock history. */
  @IsOptional() @IsBoolean() tracksLots?: boolean;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) minLevel?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) reorderQty?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) unitPrice?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) costPrice?: number;
  /** The tax code (from the company's tax rates) that applies when this item is sold. */
  @IsOptional() @IsString() @Length(1, 20) salesTaxCode?: string;
  /** Sizes. Only for PRODUCT items. */
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => CreateVariantDto) variants?: CreateVariantDto[];
}
