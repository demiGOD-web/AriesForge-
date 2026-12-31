import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DOCUMENT_KEYS, DocumentKey, formatDocumentNumber } from './document-keys';

/**
 * Issues the next number of a series and returns the one just issued.
 *
 * One statement does everything: the first call for a company inserts the row, later calls lock it with
 * ON CONFLICT DO UPDATE. Two people asking at once are queued on that row lock, so each gets a different number.
 * Because it runs in the CALLER'S transaction, a document that fails to save also rolls the number back: no gaps.
 * PostgreSQL SEQUENCE objects do not give this (they skip numbers after a rollback and need one object per company).
 *
 * $1 id, $2 tenantId, $3 key, $4 default prefix, $5 default padding. Placeholders are bound, never concatenated.
 */
export const ISSUE_NUMBER_SQL = `INSERT INTO "DocumentSequence" ("id","tenantId","key","prefix","padding","nextValue","createdAt","updatedAt")
VALUES ($1, $2, $3, $4, $5, 2, now(), now())
ON CONFLICT ("tenantId","key") DO UPDATE SET "nextValue" = "DocumentSequence"."nextValue" + 1, "updatedAt" = now()
RETURNING "prefix", "padding", ("nextValue" - 1) AS "issued"`;

export type IssuedNumber = { number: string; value: number; prefix: string; padding: number };

@Injectable()
export class DocumentNumberService {
  /** Call inside TenantPrismaService.run / runAudited, in the same transaction as the document being created. */
  async issue(tx: Prisma.TransactionClient, tenantId: string, key: DocumentKey): Promise<IssuedNumber> {
    const d = DOCUMENT_KEYS[key];
    if (!d) throw new Error('Unknown document key');
    const id = 'seq_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const rows = await tx.$queryRawUnsafe<Array<{ prefix: string; padding: number; issued: number | bigint }>>(ISSUE_NUMBER_SQL, id, tenantId, key, d.prefix, d.padding);
    const r = rows[0];
    const value = Number(r.issued);
    return { number: formatDocumentNumber(r.prefix, r.padding, value), value, prefix: r.prefix, padding: r.padding };
  }
}
