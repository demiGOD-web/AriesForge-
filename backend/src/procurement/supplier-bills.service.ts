import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccountingService } from '../accounting/accounting.service';
import { rateToE12, toBase } from '../accounting/posting-math';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { CreateSupplierBillDto, ListSupplierBillsDto, PaySupplierBillDto } from './dto/supplier-bills.dto';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;
const isUnique = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === 'P2002';
const num = (n: number) => { const t = n.toFixed(6); return micro(t); };

/**
 * What the company owes its suppliers. A bill is typed in from the supplier's invoice, approved by a second person,
 * and paid in as many parts as needed. Approved bills and payments reach the books through the accounting posting run.
 */
@Injectable()
export class SupplierBillsService {
  constructor(private readonly db: TenantPrismaService, private readonly accounting: AccountingService) {}

  list(tenantId: string, q: ListSupplierBillsDto) {
    return this.db.run(tenantId, tx => tx.supplierInvoice.findMany({ where: { tenantId, ...(q.status ? { status: q.status as any } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) }, include: { supplier: { select: { id: true, code: true, name: true } } }, orderBy: { invoiceDate: 'desc' }, take: q.limit ?? 100, skip: q.skip ?? 0 }));
  }

  get(tenantId: string, id: string) {
    return this.db.run(tenantId, async tx => {
      const bill = await tx.supplierInvoice.findFirst({ where: { tenantId, id }, include: { supplier: { select: { id: true, code: true, name: true } }, payments: { orderBy: { paymentDate: 'asc' } } } });
      if (!bill) throw new NotFoundException('Supplier bill not found');
      return bill;
    });
  }

  createBill(tenantId: string, userId: string, dto: CreateSupplierBillDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const supplier = await tx.supplier.findFirst({ where: { tenantId, id: dto.supplierId, isActive: true } });
      if (!supplier) throw new NotFoundException('Supplier not found');
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
      if (!tenant) throw new NotFoundException('Company not found');
      let currency = (dto.currencyCode ?? tenant.baseCurrencyCode).toUpperCase();
      if (dto.purchaseOrderId) {
        const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id: dto.purchaseOrderId } });
        if (!po) throw new NotFoundException('Purchase order not found');
        if (po.supplierId !== supplier.id) throw new BadRequestException('The order belongs to a different supplier');
        if (po.status === 'DRAFT' || po.status === 'CANCELLED') throw new BadRequestException('Only an approved order can be billed');
        if (!dto.currencyCode) currency = po.currencyCode; else if (currency !== po.currencyCode) throw new BadRequestException(`The order is in ${po.currencyCode}`);
      }
      const invoiceDate = new Date(dto.invoiceDate);
      const fx = await this.accounting.effectiveRate(tx, tenantId, currency, tenant.baseCurrencyCode, invoiceDate);
      if (!fx) throw new BadRequestException(`No exchange rate from ${currency} to ${tenant.baseCurrencyCode} on that date; add one first`);
      const subtotal = num(dto.subtotal), tax = num(dto.taxAmount ?? 0), total = subtotal + tax;
      const baseTotal = toBase(total, rateToE12(fx));
      const dueDate = dto.dueDate ? new Date(dto.dueDate) : supplier.paymentTermsDays ? new Date(invoiceDate.getTime() + supplier.paymentTermsDays * DAY_MS) : null;
      try {
        return await tx.supplierInvoice.create({ data: { tenantId, supplierId: supplier.id, purchaseOrderId: dto.purchaseOrderId, invoiceNumber: dto.invoiceNumber.trim(), supplierReference: dto.supplierReference?.trim(), invoiceDate, dueDate, currencyCode: currency, baseCurrencyCode: tenant.baseCurrencyCode, exchangeRateToBase: fx, subtotal: D(subtotal), taxAmount: D(tax), total: D(total), baseTotal: D(baseTotal), createdBy: userId } });
      } catch (e) { if (isUnique(e)) throw new ConflictException('This supplier already has a bill with that invoice number'); throw e; }
    }, { action: 'SUPPLIER_BILL_CREATED', entityType: 'SupplierInvoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, total: r.total.toString(), currencyCode: r.currencyCode }) });
  }

  approveBill(tenantId: string, userId: string, id: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const bill = await tx.supplierInvoice.findFirst({ where: { tenantId, id } });
      if (!bill) throw new NotFoundException('Supplier bill not found');
      if (bill.status !== 'DRAFT') throw new ConflictException('Only a draft bill can be approved');
      if (bill.createdBy === userId) throw new ConflictException('Maker-checker policy: the person who entered a bill cannot approve it');
      const done = await tx.supplierInvoice.updateMany({ where: { id, tenantId, status: 'DRAFT', createdBy: { not: userId } }, data: { status: 'APPROVED', approvedBy: userId, approvedAt: new Date() } });
      if (done.count !== 1) throw new ConflictException('The bill changed while it was being approved');
      return { id, invoiceNumber: bill.invoiceNumber, status: 'APPROVED' };
    }, { action: 'SUPPLIER_BILL_APPROVED', entityType: 'SupplierInvoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber }) });
  }

  voidBill(tenantId: string, userId: string, id: string, reason: string) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const bill = await tx.supplierInvoice.findFirst({ where: { tenantId, id } });
      if (!bill) throw new NotFoundException('Supplier bill not found');
      if (bill.status !== 'DRAFT' && bill.status !== 'APPROVED') throw new ConflictException('Only a bill with no payments can be voided');
      const done = await tx.supplierInvoice.updateMany({ where: { id, tenantId, status: bill.status, amountPaid: 0 }, data: { status: 'VOID' } });
      if (done.count !== 1) throw new ConflictException('The bill changed while it was being voided');
      return { id, invoiceNumber: bill.invoiceNumber, status: 'VOID', wasApproved: bill.status === 'APPROVED', reason: reason.trim() };
    }, { action: 'SUPPLIER_BILL_VOIDED', entityType: 'SupplierInvoice', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, wasApproved: r.wasApproved, reason: r.reason }) });
  }

  payBill(tenantId: string, userId: string, id: string, dto: PaySupplierBillDto) {
    return this.db.runAudited(tenantId, userId, async tx => {
      const bill = await tx.supplierInvoice.findFirst({ where: { tenantId, id } });
      if (!bill) throw new NotFoundException('Supplier bill not found');
      if (bill.status !== 'APPROVED' && bill.status !== 'PARTIALLY_PAID') throw new ConflictException('Only an approved bill with something left to pay can be paid');
      const paidBefore = micro(bill.amountPaid), total = micro(bill.total), amount = num(dto.amount);
      if (amount > total - paidBefore) throw new BadRequestException('That is more than is still owed on this bill');
      const at = dto.paymentDate ? new Date(dto.paymentDate) : new Date();
      if (at.getTime() > Date.now() + DAY_MS) throw new BadRequestException('A payment cannot be dated in the future');
      const fx = await this.accounting.effectiveRate(tx, tenantId, bill.currencyCode, bill.baseCurrencyCode, at);
      if (!fx) throw new BadRequestException(`No exchange rate from ${bill.currencyCode} to ${bill.baseCurrencyCode} on that date; add one first`);
      const paidAfter = paidBefore + amount, status = paidAfter === total ? 'PAID' : 'PARTIALLY_PAID';
      const moved = await tx.supplierInvoice.updateMany({ where: { id, tenantId, status: bill.status, amountPaid: bill.amountPaid }, data: { amountPaid: D(paidAfter), status } });
      if (moved.count !== 1) throw new ConflictException('The bill changed while the payment was being entered; look at it again');
      let pay;
      try {
        pay = await tx.supplierPayment.create({ data: { tenantId, supplierId: bill.supplierId, supplierInvoiceId: id, paymentReference: dto.paymentReference.trim(), paymentDate: at, currencyCode: bill.currencyCode, amount: D(amount), baseAmount: D(toBase(amount, rateToE12(fx))), exchangeRateToBase: fx, createdBy: userId } });
      } catch (e) { if (isUnique(e)) throw new ConflictException('A payment with that reference has already been entered'); throw e; }
      return { id: pay.id, billId: id, invoiceNumber: bill.invoiceNumber, amount: fromMicro(amount), status, paymentReference: pay.paymentReference };
    }, { action: 'SUPPLIER_BILL_PAID', entityType: 'SupplierPayment', entityId: r => r.id, metadata: r => ({ invoiceNumber: r.invoiceNumber, amount: r.amount, status: r.status, paymentReference: r.paymentReference }) });
  }
}
