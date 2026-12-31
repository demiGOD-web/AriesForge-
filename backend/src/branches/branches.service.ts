import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { isWithinLimit } from '../common/license/license';
import { CreateBranchDto } from './dto/create-branch.dto';
@Injectable()
export class BranchesService {
  constructor(private readonly tenantDb: TenantPrismaService) {}
  list(tenantId: string) { return this.tenantDb.run(tenantId, tx => tx.branch.findMany({ where: { tenantId }, orderBy: [{ isHeadOffice: 'desc' }, { name: 'asc' }] })); }
  async create(tenantId: string, userId: string, dto: CreateBranchDto) {
    const countryCode = dto.countryCode.toUpperCase(); const currency = dto.operatingCurrencyCode.toUpperCase(); const code = dto.code.trim().toUpperCase();
    return this.tenantDb.runAudited(tenantId, userId, async tx => {
      const plan = await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxBranches: true } });
      if (!isWithinLimit(await tx.branch.count({ where: { tenantId, isActive: true } }), plan?.maxBranches)) {
        throw new ForbiddenException('Your plan\'s branch limit has been reached. Contact support to upgrade.');
      }
      const tc = await tx.tenantCountry.findUnique({ where: { tenantId_countryCode: { tenantId, countryCode } } });
      if (!tc?.isActive) throw new UnprocessableEntityException('Activate this country for the company before adding a branch');
      const curr = await tx.currency.findUnique({ where: { code: currency } });
      if (!curr?.isActive) throw new UnprocessableEntityException('Operating currency is unavailable');
      try { return await tx.branch.create({ data: { tenantId, countryCode, operatingCurrencyCode: currency, code, name: dto.name.trim(), address: dto.address, city: dto.city, postalCode: dto.postalCode, timeZone: dto.timeZone } }); }
      catch (e) { if (this.unique(e)) throw new ConflictException('A branch with this code already exists'); throw e; }
    }, { action: 'BRANCH_CREATED', entityType: 'Branch', entityId: r => r.id, metadata: r => ({ code: r.code, countryCode: r.countryCode, operatingCurrencyCode: r.operatingCurrencyCode }) });
  }
  async get(tenantId: string, id: string) { return this.tenantDb.run(tenantId, async tx => { const row = await tx.branch.findFirst({ where: { tenantId, id } }); if (!row) throw new NotFoundException('Branch not found'); return row; }); }
  private unique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as {code?:string}).code === 'P2002'; }
}
