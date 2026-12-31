import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DOCUMENT_KEYS, formatDocumentNumber, isDocumentKey } from './document-keys';
import { UpdateSeriesDto } from './dto/update-series.dto';

@Injectable()
export class NumberingService {
  constructor(private readonly db: TenantPrismaService) {}

  /** Every known series with this company's settings (defaults where it has not used or changed one). */
  list(tenantId: string) {
    return this.db.run(tenantId, async (tx) => {
      const rows = await tx.documentSequence.findMany({ where: { tenantId } });
      const by = new Map(rows.map((r) => [r.key, r]));
      return Object.entries(DOCUMENT_KEYS).map(([key, d]) => {
        const r = by.get(key);
        const prefix = r?.prefix ?? d.prefix, padding = r?.padding ?? d.padding, nextValue = r?.nextValue ?? 1;
        return { key, label: d.label, prefix, padding, nextValue, next: formatDocumentNumber(prefix, padding, nextValue), used: !!r && r.nextValue > 1 };
      });
    });
  }

  /** Change how a series looks, or move its next number up. Never lowers the next number (that would repeat numbers). */
  async update(tenantId: string, userId: string, key: string, dto: UpdateSeriesDto) {
    if (!isDocumentKey(key)) throw new NotFoundException('Unknown number series');
    const d = DOCUMENT_KEYS[key];
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const id = 'seq_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const prefix = dto.prefix ?? null, padding = dto.padding ?? null, next = dto.nextValue ?? null;
      // One statement: GREATEST means a concurrent issue can never be undone by this edit.
      const rows = await tx.$queryRaw<Array<{ prefix: string; padding: number; nextValue: number }>>`
        INSERT INTO "DocumentSequence" ("id","tenantId","key","prefix","padding","nextValue","createdAt","updatedAt")
        VALUES (${id}, ${tenantId}, ${key}, COALESCE(${prefix}::text, ${d.prefix}), COALESCE(${padding}::int, ${d.padding}), COALESCE(${next}::int, 1), now(), now())
        ON CONFLICT ("tenantId","key") DO UPDATE SET
          "prefix" = COALESCE(${prefix}::text, "DocumentSequence"."prefix"),
          "padding" = COALESCE(${padding}::int, "DocumentSequence"."padding"),
          "nextValue" = GREATEST("DocumentSequence"."nextValue", COALESCE(${next}::int, 0)),
          "updatedAt" = now()
        RETURNING "prefix", "padding", "nextValue"`;
      const r = rows[0];
      if (dto.nextValue !== undefined && r.nextValue > dto.nextValue) {
        // Thrown inside the transaction, so nothing above is kept.
        throw new ConflictException(`The next number cannot be lowered: it is already ${r.nextValue}`);
      }
      return { key, label: d.label, prefix: r.prefix, padding: r.padding, nextValue: r.nextValue, next: formatDocumentNumber(r.prefix, r.padding, r.nextValue) };
    }, { action: 'NUMBER_SERIES_UPDATED', entityType: 'DocumentSequence', entityId: (r) => r.key, metadata: (r) => ({ prefix: r.prefix, padding: r.padding, nextValue: r.nextValue }) });
  }
}
