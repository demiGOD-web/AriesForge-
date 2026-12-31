import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { DiscrepancyResolution, TransferStatus } from '@prisma/client';

const QTY = { maxDecimalPlaces: 6 } as const;

export class SendLineDto {
  @IsString() productId!: string;
  @IsOptional() @IsString() variantId?: string;
  @Type(() => Number) @IsNumber(QTY) @Min(0.000001) qty!: number;
  /** Lot-tracked items only: send from this lot. Leave out and the earliest-expiring usable lots are used. */
  @IsOptional() @IsString() lotId?: string;
}

export class SendTransferDto {
  @IsString() fromWarehouseId!: string;
  @IsString() toWarehouseId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SendLineDto) lines!: SendLineDto[];
  @IsOptional() @IsString() @Length(1, 500) notes?: string;
  @IsOptional() @IsDateString() sentAt?: string;
}

export class ReceiveLineDto {
  @IsString() lineId!: string;
  /** What actually arrived. Cannot be more than was sent. */
  @Type(() => Number) @IsNumber(QTY) @Min(0) qtyReceived!: number;
}

export class ReceiveTransferDto {
  /** Lines left out are taken as received in full. */
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) lines?: ReceiveLineDto[];
  /** Required when anything arrived short. */
  @IsOptional() @IsString() @Length(1, 500) discrepancyNote?: string;
  @IsOptional() @IsDateString() receivedAt?: string;
}

export class CancelTransferDto {
  @IsOptional() @IsString() @Length(1, 500) reason?: string;
}

export class ResolveDiscrepancyDto {
  /** WRITTEN_OFF: the missing stock is accepted as lost. RETURNED: it was found and goes back into the sender's stock. */
  @IsEnum(DiscrepancyResolution) resolution!: DiscrepancyResolution;
  @IsString() @Length(1, 500) note!: string;
}

export class ListTransfersDto {
  @IsOptional() @IsEnum(TransferStatus) status?: TransferStatus;
  /** "open" = received short and not yet resolved. */
  @IsOptional() @IsIn(['open']) discrepancy?: 'open';
  @IsOptional() @IsString() fromWarehouseId?: string;
  @IsOptional() @IsString() toWarehouseId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
}
