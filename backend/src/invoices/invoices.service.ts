import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { customerBalance } from '../receivables/receivables-balance';
import { micro } from '../sync/sync-count.parse';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
@Injectable()
export class InvoicesService {
 constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}
 list(tenantId: string) { return this.db.run(tenantId, tx => tx.invoice.findMany({ where: { tenantId }, include: { customer: { select: { id: true, name: true } }, branch: { select: { id: true, name: true } }, items: true }, orderBy: { issueDate: 'desc' }, take: 300 })); }
 async create(tenantId: string, userId: string, dto: CreateInvoiceDto) { return this.db.runAudited(tenantId, userId, async tx => { const [tenant, branch, customer, currency] = await Promise.all([tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } }), tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true } }), tx.customer.findFirst({ where: { tenantId, id: dto.customerId } }), tx.currency.findUnique({ where: { code: dto.currencyCode.toUpperCase() } })]); if (!tenant || !branch || !customer || !currency?.isActive) throw new NotFoundException('Tenant, branch, customer or currency not found'); const rate = currency.code === tenant.baseCurrencyCode ? new Prisma.Decimal(1) : (await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: currency.code, toCurrencyCode: tenant.baseCurrencyCode, effectiveAt: { lte: dto.issueDate ? new Date(dto.issueDate) : new Date() } }, orderBy: { effectiveAt: 'desc' } }))?.rate; if (!rate || new Prisma.Decimal(rate).lte(0)) throw new BadRequestException(`No effective exchange rate found for ${currency.code} to ${tenant.baseCurrencyCode}`); const items = []; let subtotal = new Prisma.Decimal(0); for (const item of dto.items) { const qty = new Prisma.Decimal(item.quantity), price = new Prisma.Decimal(item.unitPrice); if (qty.lte(0) || price.isNegative()) throw new BadRequestException('Invoice quantities must be positive and prices cannot be negative'); let productName = item.productName, sku = item.sku; if (item.productId) { const product = await tx.product.findFirst({ where: { tenantId, id: item.productId, isActive: true } }); if (!product) throw new BadRequestException('An invoice product does not belong to this company'); productName = product.name; sku = product.sku; } const lineTotal = qty.mul(price); subtotal = subtotal.add(lineTotal); items.push({ tenantId, productId: item.productId, productName, sku, quantity: qty, unitPrice: price, lineTotal }); } const baseSubtotal = subtotal.mul(rate); const issueDate = dto.issueDate ? new Date(dto.issueDate) : new Date(); const earliestDue = new Date(dto.issueDate ? issueDate.getTime() : issueDate.getTime() - 86_400_000).toISOString().slice(0, 10); if (dto.dueDate && dto.dueDate.slice(0, 10) < earliestDue) throw new BadRequestException('Due date cannot be before the issue date'); const invoiceNumber = (await this.numbers.issue(tx, tenantId, 'SALES_INVOICE')).number; return tx.invoice.create({ data: { tenantId, branchId: branch.id, customerId: customer.id, invoiceNumber, issueDate, dueDate: dto.dueDate ? new Date(dto.dueDate) : null, currencyCode: currency.code, baseCurrencyCode: tenant.baseCurrencyCode, exchangeRateToBase: rate, subtotal, total: subtotal, baseSubtotal, baseTotal: baseSubtotal, notes: dto.notes, items: { create: items } }, include: { items: true, customer: { select: { id: true, name: true } } } }); }, { action: 'INVOICE_CREATED', entityType: 'Invoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, total: r.total.toString(), currencyCode: r.currencyCode, customerId: r.customerId, branchId: r.branchId }) }); }

  /** DRAFT -> SENT: tax is fixed, and the customer now owes the total. */
  issue(tenantId: string, userId: string, id: string, taxConfigurationId?: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const inv = await this.locked(tx, tenantId, id);
      if (inv.status !== 'DRAFT') throw new BadRequestException('Only a draft can be issued');
      // Customer payments are recorded in the company currency, so only that currency can be settled for now.
      if (inv.currencyCode !== inv.baseCurrencyCode) throw new BadRequestException(`Only ${inv.baseCurrencyCode} invoices can be issued at present`);
      const now = new Date();
      const branch = taxConfigurationId ? await tx.branch.findFirst({ where: { tenantId, id: inv.branchId }, select: { countryCode: true } }) : null;
      const tax = taxConfigurationId && branch ? await tx.taxConfiguration.findFirst({ where: { tenantId, id: taxConfigurationId, countryCode: branch.countryCode, isActive: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } }) : null;
      if (taxConfigurationId && !tax) throw new BadRequestException('That tax rate is not in force in this branch\'s country');
      if (tax?.taxType === 'WITHHOLDING_TAX') throw new BadRequestException('Withholding tax cannot be added to an invoice');
      const dp = (await tx.currency.findUnique({ where: { code: inv.currencyCode }, select: { decimalPlaces: true } }))?.decimalPlaces ?? 2;
      const subtotal = new Prisma.Decimal(inv.subtotal).toDecimalPlaces(dp);
      const taxAmount = subtotal.mul(tax?.rate ?? 0).div(100).toDecimalPlaces(dp);
      const total = subtotal.add(taxAmount);
      if (total.lte(0)) throw new BadRequestException('An invoice with nothing to pay cannot be issued');
      const c = await tx.customer.findFirst({ where: { tenantId, id: inv.customerId }, select: { creditLimit: true } });
      if (c?.creditLimit == null) throw new BadRequestException('This customer has no credit account: set a credit limit first');
      if ((await customerBalance(tx, tenantId, inv.customerId)) + micro(total) > micro(c.creditLimit)) throw new BadRequestException('This invoice would exceed the credit limit');
      return tx.invoice.update({ where: { id }, data: { status: 'SENT', issuedAt: now, taxConfigurationId: tax?.id ?? null, taxRate: tax?.rate ?? null, subtotal, taxAmount, total, baseSubtotal: subtotal, baseTaxAmount: taxAmount, baseTotal: total } });
    }, { action: 'INVOICE_ISSUED', entityType: 'Invoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, total: r.total.toString() }) });
  }
  voidInvoice(tenantId: string, userId: string, id: string, reason: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const why = reason?.trim();
      if (!why) throw new BadRequestException('Say why the invoice is being voided');
      const inv = await this.locked(tx, tenantId, id);
      if (inv.status === 'VOID') throw new BadRequestException('The invoice is already void');
      if (inv.status !== 'DRAFT' && (await customerBalance(tx, tenantId, inv.customerId)) < micro(inv.baseTotal)) throw new BadRequestException('Payments already cover this invoice: void the payment first');
      return tx.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidReason: why } });
    }, { action: 'INVOICE_VOIDED', entityType: 'Invoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, reason: r.voidReason }) });
  }
  /** Same lock that customer payments take, then a fresh read. */
  private async locked(tx: any, tenantId: string, id: string) {
    const first = await tx.invoice.findFirst({ where: { tenantId, id }, select: { customerId: true } });
    if (!first) throw new NotFoundException('Invoice not found');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${tenantId}:${first.customerId}`}))`;
    return tx.invoice.findFirst({ where: { tenantId, id } });
  }
}
