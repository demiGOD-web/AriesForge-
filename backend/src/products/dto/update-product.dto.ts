import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateProductDto } from './create-product.dto';

/** The kind and the sizes are not changed here: kind is fixed once stock can exist; sizes have their own routes. */
export class UpdateProductDto extends PartialType(OmitType(CreateProductDto, ['kind', 'variants'] as const)) {
  @IsOptional() @IsBoolean() isActive?: boolean;
}
