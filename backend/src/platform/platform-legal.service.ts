import { ConflictException, Injectable } from '@nestjs/common';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { PublishLegalVersionDto } from './dto/legal-version.dto';
import { PlatformAuditService } from './platform-audit.service';

/** Publishing a legal document version (SaaS owner only). The new version becomes the active one; older ones stay for the record. */
@Injectable()
export class PlatformLegalService {
  constructor(private readonly db: PlatformPrismaService, private readonly audit: PlatformAuditService) {}

  list() {
    return this.db.legalDocumentVersion.findMany({ orderBy: [{ documentType: 'asc' }, { publishedAt: 'desc' }], take: 200 });
  }

  async publish(adminId: string, dto: PublishLegalVersionDto) {
    return this.db.$transaction(async (tx) => {
      const exists = await tx.legalDocumentVersion.findUnique({ where: { documentType_version: { documentType: dto.documentType, version: dto.version } }, select: { id: true } });
      if (exists) throw new ConflictException('That version already exists. Published versions never change; publish a new version number.');
      await tx.legalDocumentVersion.updateMany({ where: { documentType: dto.documentType, isActive: true }, data: { isActive: false } });
      const row = await tx.legalDocumentVersion.create({ data: {
        documentType: dto.documentType, version: dto.version, contentUrl: dto.contentUrl,
        contentSha256: dto.contentSha256 ?? null, effectiveAt: dto.effectiveAt ? new Date(dto.effectiveAt) : new Date(), isActive: true,
      } });
      await this.audit.record(tx, { adminId, action: 'LEGAL_VERSION_PUBLISHED', metadata: { documentType: dto.documentType, version: dto.version } });
      return row;
    });
  }
}
