import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CreateExchangeRateDto } from './dto/create-exchange-rate.dto';
@Injectable()
export class ExchangeRatesService {
 constructor(private readonly db: TenantPrismaService) {}
 list(tenantId: string) { return this.db.run(tenantId, tx => tx.exchangeRate.findMany({ where: { tenantId }, include: { fromCurrency: true, toCurrency: true }, orderBy: { effectiveAt: 'desc' }, take: 500 })); }
 create(tenantId: string, userId: string, dto: CreateExchangeRateDto) { return this.db.runAudited(tenantId, userId, async tx => { const from = dto.fromCurrencyCode.toUpperCase(), to = dto.toCurrencyCode.toUpperCase(), rate = new Prisma.Decimal(dto.rate); if (from === to || rate.lte(0)) throw new BadRequestException('Currencies must differ and rate must be positive'); const [a, b] = await Promise.all([tx.currency.findUnique({ where: { code: from } }), tx.currency.findUnique({ where: { code: to } })]); if (!a?.isActive || !b?.isActive) throw new BadRequestException('Both currencies must be active'); return tx.exchangeRate.create({ data: { tenantId, fromCurrencyCode: from, toCurrencyCode: to, rate, effectiveAt: new Date(dto.effectiveAt), source: dto.source?.trim() } }); }, { action: 'EXCHANGE_RATE_CREATED', entityType: 'ExchangeRate', entityId: r => r.id, metadata: r => ({ from: r.fromCurrencyCode, to: r.toCurrencyCode, rate: r.rate.toString(), effectiveAt: r.effectiveAt.toISOString() }) }); }
}
