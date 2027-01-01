import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsInt, Matches, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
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
  /** What was meant to be made, for yield. */
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0.000001) plannedQty?: number;
  /** Units spoilt during the run. They use materials but never enter stock. */
  @IsOptional() @Type(() => Number) @IsNumber(QTY) @Min(0) rejectedQty?: number;
  /** How much good product was made. */
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) qtyOut!: number;
  /** What was used. Leave out to use the recipe scaled to the quantity made. */
  @IsOptional() @IsArray() @ArrayMaxSize(120) @ValidateNested({ each: true }) @Type(() => RunLineDto) lines?: RunLineDto[];
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
  @IsOptional() @IsDateString() producedAt?: string;
  /** The open plan this run is for. */
  @IsOptional() @IsString() planId?: string;
}

export class ListRunsDto {
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}

export const PLAN_STATUSES = ['DRAFT', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;

export class CreatePlanDto {
  @IsString() warehouseId!: string;
  @IsString() productId!: string;
  @IsOptional() @IsString() variantId?: string;
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) @Max(1_000_000_000) qty!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dueDate must be YYYY-MM-DD' }) @IsDateString() dueDate!: string;
  @IsOptional() @IsString() @Length(1, 240) notes?: string;
}

export class PlanStatusDto {
  @IsIn(PLAN_STATUSES) status!: (typeof PLAN_STATUSES)[number];
}

export class ReportDto {
  /** Start of the period (inclusive) and end (exclusive). The browser sends its own midnight, so days match the user's clock. */
  @IsDateString() from!: string;
  @IsDateString() to!: string;
  /** Start of the period to compare with (consumption only). It ends where this period starts. Default: the same length. */
  @IsOptional() @IsDateString() previousFrom?: string;
  @IsOptional() @IsString() warehouseId?: string;
}
