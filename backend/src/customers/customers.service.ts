import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CreateCustomerDto } from './dto/create-customer.dto';
@Injectable()
export class CustomersService {
  constructor(private readonly tenantDb: TenantPrismaService) {}
  list(tenantId: string, skip = 0) { return this.tenantDb.run(tenantId, tx => tx.customer.findMany({ where: { tenantId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 200, skip })); }
  async create(tenantId: string, userId: string, dto: CreateCustomerDto) { return this.tenantDb.runAudited(tenantId, userId, async tx => {
    const countryCode = dto.countryCode?.toUpperCase();
    if (countryCode && !(await tx.tenantCountry.findUnique({ where: { tenantId_countryCode: { tenantId, countryCode } } }))?.isActive) throw new UnprocessableEntityException('Customer country is not enabled for this company');
    return tx.customer.create({ data: { tenantId, name: dto.name.trim(), email: dto.email?.trim().toLowerCase(), phone: dto.phone, address: dto.address, city: dto.city, postalCode: dto.postalCode, countryCode, taxNumber: dto.taxNumber } });
  }, { action: 'CUSTOMER_CREATED', entityType: 'Customer', entityId: r => r.id }); }
  async get(tenantId: string, id: string) { return this.tenantDb.run(tenantId, async tx => { const row = await tx.customer.findFirst({ where: { tenantId, id } }); if (!row) throw new NotFoundException('Customer not found'); return row; }); }
  async update(tenantId: string, userId: string, id: string, dto: Partial<CreateCustomerDto>) { return this.tenantDb.runAudited(tenantId, userId, async tx => {
    const exists = await tx.customer.findFirst({ where: { tenantId, id }, select: { id: true } }); if (!exists) throw new NotFoundException('Customer not found');
    const countryCode = dto.countryCode?.toUpperCase();
    if (countryCode && !(await tx.tenantCountry.findUnique({ where: { tenantId_countryCode: { tenantId, countryCode } } }))?.isActive) throw new UnprocessableEntityException('Customer country is not enabled for this company');
    try { return await tx.customer.update({ where: { id }, data: { ...dto, countryCode, email: dto.email?.trim().toLowerCase(), name: dto.name?.trim() } }); }
    catch (e) { if (this.unique(e)) throw new ConflictException('Customer update conflicts with existing data'); throw e; }
  }, { action: 'CUSTOMER_UPDATED', entityType: 'Customer', entityId: r => r.id, metadata: () => ({ changedFields: Object.keys(dto).filter(k => (dto as Record<string, unknown>)[k] !== undefined) }) }); }
  private unique(e: unknown) { return !!e && typeof e === 'object' && 'code' in e && (e as {code?:string}).code === 'P2002'; }
}
