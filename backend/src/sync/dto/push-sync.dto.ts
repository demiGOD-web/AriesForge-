import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsInt, IsObject, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

/** Kept in step with the SyncEntityType / SyncOp enums in schema.prisma (a test checks this). */
export const SYNC_ENTITY_TYPES = ['SALE', 'STOCK_MOVEMENT', 'STOCK_COUNT', 'PRODUCTION_RUN', 'REJECTION', 'DELIVERY'] as const;
export const SYNC_OPS = ['CREATE', 'UPDATE', 'VOID'] as const;
export type SyncEntityTypeName = (typeof SYNC_ENTITY_TYPES)[number];
export type SyncOpName = (typeof SYNC_OPS)[number];

export const MAX_PUSH_ENTRIES = 200;
export const MAX_PAYLOAD_BYTES = 16_384;

export class SyncEntryDto {
  /** The device's own running number for this change, starting at 1. */
  @IsInt() @Min(1) @Max(2_000_000_000) deviceSeq!: number;
  @IsEnum(SYNC_ENTITY_TYPES) entityType!: SyncEntityTypeName;
  /** The device's id for the record (for example a receipt number or a UUID). */
  @IsString() @MaxLength(64) @Matches(/^[A-Za-z0-9._:-]{1,64}$/) entityId!: string;
  @IsEnum(SYNC_OPS) op!: SyncOpName;
  /** The record itself. Treated as untrusted data: stored and relayed, never run or applied by the server. */
  @IsObject() payload!: Record<string, unknown>;
  /** When the change was made on the device. */
  @IsDateString() clientTime!: string;
}

export class PushSyncDto {
  @IsUUID() deviceId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_PUSH_ENTRIES) @ValidateNested({ each: true }) @Type(() => SyncEntryDto) entries!: SyncEntryDto[];
}
