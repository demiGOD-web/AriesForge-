import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { CashMovementKind, PaymentMethod, TillSessionStatus } from '@prisma/client';

export class CreateTillDto {
 /** Short code printed on receipts and reports, for example T1 or MAIN-02. */
 @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/, { message: 'code may use letters, digits, dot, dash and underscore (up to 20 characters)' }) code!: string;
 @IsString() @Length(1, 80) name!: string;
 /** The stock location the till sells from (an outlet or a bakery shop). */
 @IsString() warehouseId!: string;
 /** True when the prices in the catalogue already contain the tax. Default true. */
 @IsOptional() @IsBoolean() pricesIncludeTax?: boolean;
}

export class UpdateTillDto {
 @IsOptional() @IsString() @Length(1, 80) name?: string;
 @IsOptional() @IsBoolean() isActive?: boolean;
 @IsOptional() @IsBoolean() pricesIncludeTax?: boolean;
}

export class OpenSessionDto {
 @IsString() tillId!: string;
 /** Cash in the drawer at the start of the shift. */
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000) openingFloat!: number;
}

export class CashMovementDto {
 @IsEnum(CashMovementKind) kind!: CashMovementKind;
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1_000_000_000) amount!: number;
 @IsString() @Length(1, 200) reason!: string;
}

export class CountDto {
 @IsEnum(PaymentMethod) method!: PaymentMethod;
 /** What was counted: the cash in the drawer, or the total on the card terminal or transfer report. */
 @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000) counted!: number;
}

export class CloseSessionDto {
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => CountDto) counts!: CountDto[];
 /** Required when anything counted differs from what the books expect. */
 @IsOptional() @IsString() @Length(1, 500) notes?: string;
}

export class ListSessionsDto {
 @IsOptional() @IsString() tillId?: string;
 @IsOptional() @IsEnum(TillSessionStatus) status?: TillSessionStatus;
 @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
 @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
