import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CreateTaxRateDto, UpdateTaxRateDto } from './dto/tax-rate.dto';

/**
 * The sales tax rates a company has set up, per country and effective date. A rate is never edited, because old sales were made
 * under it: end the old rate and add a new one. Sales copy the rate they used onto each line.
 */
@Injectable()
export class TaxRatesService {
  constructor(private readonly db: TenantPrismaService) {}

  taxRates(tenantId: string, countryCode?: string) {
    return this.db.run(tenantId, (tx) => tx.taxConfiguration.findMany({
      where: { tenantId, ...(countryCode ? { countryCode: countryCode.toUpperCase() } : {}) },
      orderBy: [{ countryCode: 'asc' }, { taxCode: 'asc' }, { effectiveFrom: 'desc' }],
    }));
  }

  async createTaxRate(tenantId: string, userId: string, dto: CreateTaxRateDto) {
    const from = new Date(dto.effectiveFrom);
    const to = dto.effectiveTo ? new Date(dto.effectiveTo) : null;
    if (to && to <= from) throw new BadRequestException('A tax rate must end after it starts');
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const countryCode = dto.countryCode.toUpperCase();
      if (!(await tx.tenantCountry.findFirst({ where: { tenantId, countryCode }, select: { countryCode: true } }))) throw new BadRequestException('The company does not work in that country: add the country first');
      return tx.taxConfiguration.create({ data: { tenantId, countryCode, name: dto.name.trim(), taxCode: dto.taxCode.trim(), taxType: dto.taxType, rate: new Prisma.Decimal(dto.ratePercent), effectiveFrom: from, effectiveTo: to } });
    }, { action: 'TAX_RATE_CREATED', entityType: 'TaxConfiguration', entityId: (r) => r.id, metadata: (r) => ({ countryCode: r.countryCode, taxCode: r.taxCode, ratePercent: r.rate.toString() }) });
  }

  async updateTaxRate(tenantId: string, userId: string, id: string, dto: UpdateTaxRateDto) {
    return this.db.runAudited(tenantId, userId, async (tx) => {
      const row = await tx.taxConfiguration.findFirst({ where: { tenantId, id } });
      if (!row) throw new NotFoundException('Tax rate not found');
      const to = dto.effectiveTo ? new Date(dto.effectiveTo) : undefined;
      if (to && to <= row.effectiveFrom) throw new BadRequestException('A tax rate must end after it starts');
      return tx.taxConfiguration.update({ where: { id }, data: { name: dto.name?.trim(), isActive: dto.isActive, effectiveTo: to } });
    }, { action: 'TAX_RATE_UPDATED', entityType: 'TaxConfiguration', entityId: (r) => r.id, metadata: (r) => ({ taxCode: r.taxCode, isActive: r.isActive }) });
  }
}
