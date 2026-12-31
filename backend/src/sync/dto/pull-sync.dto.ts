import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class PullSyncDto {
  /** The device asking. Its own entries are not sent back. */
  @IsUUID() deviceId!: string;
  /** Last server position the device has already seen (0 on a first sync). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) since?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
