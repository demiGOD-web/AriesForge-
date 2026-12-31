import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { MAX_PAYLOAD_BYTES, PushSyncDto } from './dto/push-sync.dto';
import { PullSyncDto } from './dto/pull-sync.dto';

const DAY_MS = 86_400_000;

/**
 * Transport for offline apps: stores the changes devices send and hands them to the other devices.
 * It does not apply a change to stock, sales or the ledger. Payloads are untrusted data; whoever consumes them later
 * must validate them like any other input.
 */
@Injectable()
export class SyncService {
  constructor(private readonly db: TenantPrismaService) {}

  async push(p: TenantPrincipal, dto: PushSyncDto) {
    const now = Date.now();
    const seen = new Set<number>();
    for (const e of dto.entries) {
      if (seen.has(e.deviceSeq)) throw new BadRequestException('The same change number appears twice in one request.');
      seen.add(e.deviceSeq);
      if (Buffer.byteLength(JSON.stringify(e.payload ?? null), 'utf8') > MAX_PAYLOAD_BYTES) throw new BadRequestException('One change is too large (limit 16 KB).');
      const t = Date.parse(e.clientTime);
      if (!Number.isFinite(t) || t > now + DAY_MS) throw new BadRequestException('A change has a time in the future.');
    }
    return this.db.runAudited(p.tenantId, p.userId, async (tx, audit) => {
      // A device id belongs to the first user who used it, so nobody can write into someone else's device history.
      const owner = await tx.syncChange.findFirst({ where: { deviceId: dto.deviceId }, select: { userId: true } });
      if (owner && owner.userId !== p.userId) throw new ForbiddenException('This device is registered to another user.');
      const existing = await tx.syncChange.findMany({ where: { deviceId: dto.deviceId, deviceSeq: { in: [...seen] } }, select: { deviceSeq: true } });
      const have = new Set(existing.map((r: { deviceSeq: number }) => r.deviceSeq));
      const fresh = dto.entries.filter((e) => !have.has(e.deviceSeq)).sort((a, b) => a.deviceSeq - b.deviceSeq);
      let serverSeq = 0;
      if (fresh.length > 0) {
        // Taking the company's counter row locks it until commit, so positions are handed out in commit order.
        const rows = await tx.$queryRaw<{ lastSeq: bigint | number }[]>`INSERT INTO "SyncCounter" ("tenantId", "lastSeq") VALUES (${p.tenantId}, ${fresh.length}) ON CONFLICT ("tenantId") DO UPDATE SET "lastSeq" = "SyncCounter"."lastSeq" + ${fresh.length} RETURNING "lastSeq"`;
        const last = Number(rows[0].lastSeq);
        const first = last - fresh.length + 1;
        await tx.syncChange.createMany({
          data: fresh.map((e, i) => ({
            tenantId: p.tenantId, serverSeq: BigInt(first + i), deviceId: dto.deviceId, deviceSeq: e.deviceSeq, userId: p.userId,
            entityType: e.entityType, entityId: e.entityId, op: e.op, payload: e.payload as object, clientTime: new Date(e.clientTime),
          })),
        });
        serverSeq = last;
      }
      audit.set({ accepted: fresh.length, duplicates: have.size });
      return { accepted: fresh.length, duplicates: have.size, serverSeq };
    }, {
      action: (r) => (r.accepted > 0 ? 'SYNC_PUSH' : 'SYNC_PUSH_NOOP'),
      entityType: 'SyncChange',
      metadata: (r) => ({ accepted: r.accepted, duplicates: r.duplicates }),
    });
  }

  async pull(p: TenantPrincipal, q: PullSyncDto) {
    const since = q.since ?? 0;
    const limit = q.limit ?? 200;
    return this.db.run(p.tenantId, async (tx) => {
      // Read the committed counter first. A push that has taken a number but not committed holds the counter lock,
      // so nothing above this value can become visible before it, and a device never skips an entry.
      const counter = await tx.syncCounter.findUnique({ where: { tenantId: p.tenantId }, select: { lastSeq: true } });
      const latest = Number(counter?.lastSeq ?? 0);
      if (since >= latest) return { entries: [], nextSince: latest, hasMore: false };
      const rows = await tx.syncChange.findMany({
        where: { serverSeq: { gt: BigInt(since), lte: BigInt(latest) }, deviceId: { not: q.deviceId } },
        orderBy: { serverSeq: 'asc' },
        take: limit + 1,
        select: { serverSeq: true, deviceId: true, deviceSeq: true, entityType: true, entityId: true, op: true, payload: true, clientTime: true },
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const entries = page.map((r) => ({ ...r, serverSeq: Number(r.serverSeq) }));
      return { entries, nextSince: hasMore ? entries[entries.length - 1].serverSeq : latest, hasMore };
    });
  }
}
