import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { ActivateCountryDto } from './dto/activate-country.dto';
@Injectable()
export class TenantService {
  constructor(private readonly tenantDb: TenantPrismaService) {}
  listCountries(tenantId: string) {
    return this.tenantDb.run(tenantId, tx => tx.tenantCountry.findMany({ where: { tenantId, isActive: true }, include: { country: true, operatingCurrency: true }, orderBy: { country: { name: 'asc' } } }));
  }
  async activateCountry(tenantId: string, userId: string, dto: ActivateCountryDto) {
    const countryCode = dto.countryCode.toUpperCase(); const operatingCurrencyCode = dto.operatingCurrencyCode.toUpperCase();
    return this.tenantDb.runAudited(tenantId, userId, async tx => {
      const [country, currency] = await Promise.all([
        tx.country.findUnique({ where: { code: countryCode } }),
        tx.currency.findUnique({ where: { code: operatingCurrencyCode } }),
      ]);
      if (!country?.isActive) throw new NotFoundException('Country is not in the active country registry');
      if (!currency?.isActive) throw new UnprocessableEntityException('Operating currency is unavailable');
      return tx.tenantCountry.upsert({
        where: { tenantId_countryCode: { tenantId, countryCode } },
        create: { tenantId, countryCode, operatingCurrencyCode, isActive: true },
        update: { operatingCurrencyCode, isActive: true },
        include: { country: true, operatingCurrency: true },
      });
    }, { action: 'TENANT_COUNTRY_ACTIVATED', entityType: 'TenantCountry', entityId: r => r.countryCode, metadata: r => ({ operatingCurrencyCode: r.operatingCurrencyCode }) });
  }

  async setAssistantOwnerEnabled(tenantId: string, userId: string, enabled: boolean) {
    return this.tenantDb.runAudited(tenantId, userId, async tx => {
      const row = await tx.tenant.update({ where: { id: tenantId }, data: { assistantOwnerEnabled: enabled }, select: { assistantOwnerEnabled: true } });
      return row;
    }, { action: 'TENANT_ASSISTANT_OWNER_SWITCHED', entityType: 'Tenant', entityId: () => tenantId, metadata: r => ({ enabled: r.assistantOwnerEnabled }) });
  }
}
