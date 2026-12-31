import { IsBooleanString, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ItemKind } from '@prisma/client';

export class ListProductsDto {
  @IsOptional() @IsEnum(ItemKind) kind?: ItemKind;
  @IsOptional() @IsBooleanString() includeInactive?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
