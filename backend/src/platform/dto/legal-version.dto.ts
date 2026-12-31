import { IsEnum, IsISO8601, IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';
import { LegalDocumentType } from '@prisma/client';

export class PublishLegalVersionDto {
  @IsEnum(LegalDocumentType) documentType!: LegalDocumentType;
  @IsString() @Matches(/^[0-9A-Za-z._-]{1,40}$/) version!: string;
  @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(500) contentUrl!: string;
  @IsOptional() @Matches(/^[0-9a-f]{64}$/) contentSha256?: string;
  /** Defaults to now. A future date publishes the version but nobody is asked to agree until then. */
  @IsOptional() @IsISO8601() effectiveAt?: string;
}
