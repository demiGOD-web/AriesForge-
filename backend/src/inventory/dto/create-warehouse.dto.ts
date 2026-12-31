import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsOptional, IsString, Length } from 'class-validator';
import { LocationType } from '@prisma/client';

/** A stock location: bakery, outlet, warehouse, quality-control warehouse or other. */
export class CreateWarehouseDto {
  /** Leave out to use the head office. */
  @IsOptional() @IsString() branchId?: string;
  /** Leave out and the server issues the next code for this type (BAK-01, OUT-01, WHS-01 ...). */
  @IsOptional() @IsString() @Length(1, 24) code?: string;
  @IsString() @Length(2, 120) name!: string;
  @IsOptional() @IsEnum(LocationType) type?: LocationType;
  /** The company's central warehouse. Only one; setting it here moves it from the old one. Warehouses only. */
  @IsOptional() @IsBoolean() isCentral?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @Length(1, 40, { each: true }) zones?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @Length(1, 40, { each: true }) wings?: string[];
}

export class UpdateWarehouseDto {
  @IsOptional() @IsString() @Length(1, 24) code?: string;
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsEnum(LocationType) type?: LocationType;
  @IsOptional() @IsBoolean() isCentral?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @Length(1, 40, { each: true }) zones?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @Length(1, 40, { each: true }) wings?: string[];
}
