import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateSupplierDto } from './create-supplier.dto';

export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {
 /** Switch a supplier off (it stays on past orders and lots) or back on. */
 @IsOptional() @IsBoolean() isActive?: boolean;
}
