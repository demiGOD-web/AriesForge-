import { TenantPrismaService } from '../database/tenant-prisma.service';

type Tx = Parameters<Parameters<TenantPrismaService['run']>[1]>[0];

/** The job whose counts are spot checks: they are compared with regular counts and never change stock. */
export const SPOT_JOB = 'Auditor';

/** Everyone in the company whose job is Auditor. Their counts are decided by the server from the job, never by a flag the device sends. */
export async function auditorIds(tx: Tx, tenantId: string): Promise<string[]> {
  const rows = await tx.tenantMembership.findMany({ where: { tenantId, isActive: true, jobRole: SPOT_JOB }, select: { userId: true, jobRole: true } });
  return rows.filter((r: { jobRole: string | null }) => r.jobRole === SPOT_JOB).map((r: { userId: string }) => r.userId);
}
