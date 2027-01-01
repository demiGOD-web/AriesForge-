import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { looksLikeCardNumber, show } from '../sales/sales-math';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { ListPaymentsDto, ReceivePaymentDto } from './dto/receivables.dto';
import { Entry, ageing, runningStatement } from './receivables-math';
import { customerBalance } from './receivables-balance';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;
const isUnique = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === 'P2002';

/**
 * Customer accounts: who owes what for goods sold on account, the credit limit, payments received, and the statement.
 * What a customer owes is never stored: it is added up from the sales on account, the credit notes and the payments,
 * so it cannot disagree with them. The same sum is checked inside the database whenever a sale on account is saved.
 */
@Injectable()
export class ReceivablesService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  /** Customers with a credit account or something owed, with what they owe and how much more they may take. */
  customers(tenantId: string) {
    return this.db.run(tenantId, async (tx) => {
      const rows: Array<{ id: string; name: string; creditLimit: string | null; balance: string }> = await tx.$queryRaw`
        SELECT c."id", c."name", c."creditLimit"::text AS "creditLimit", customer_account_balance(c."tenantId", c."id")::text AS "balance"
        FROM "Customer" c WHERE c."tenantId" = ${tenantId} AND (c."creditLimit" IS NOT NULL OR customer_account_balance(c."tenantId", c."id") <> 0)
        ORDER BY c."name", c."id" LIMIT 500`;
      return rows.map((r) => this.view(r.id, r.name, r.creditLimit, r.balance));
    });
  }

  /** What one customer owes and how much more may be sold on account. Open to the till, which needs it before a sale. */
  balance(tenantId: string, customerId: string) {
    return this.db.run(tenantId, async (tx) => {
      const c = await tx.customer.findFirst({ where: { tenantId, id: customerId }, select: { id: true, name: true, creditLimit: true } });
      if (!c) throw new NotFoundException('Customer not found');
      return this.view(c.id, c.name, c.creditLimit === null ? null : c.creditLimit.toString(), fromMicro(await customerBalance(tx, tenantId, c.id)));
    });
  }

  private view(id: string, name: string, limit: string | null, balance: string) {
    const bal = micro(balance);
    const lim = limit === null ? null : micro(limit);
    return { customerId: id, name, creditLimit: lim === null ? null : fromMicro(lim), balance: fromMicro(bal), available: lim === null ? null : fromMicro(lim - bal), overLimit: lim !== null && bal > lim };
  }

  async setCreditLimit(p: TenantPrincipal, customerId: string, creditLimit: number | null | undefined) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const found = await tx.customer.findFirst({ where: { tenantId: p.tenantId, id: customerId }, select: { id: true } });
      if (!found) throw new NotFoundException('Customer not found');
      // Wait for any sale on account being rung for this customer, so the change takes effect cleanly between two sales.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${p.tenantId}:${customerId}`}))`;
      const limit = creditLimit === null || creditLimit === undefined ? null : D(micro(creditLimit));
      await tx.customer.updateMany({ where: { tenantId: p.tenantId, id: customerId }, data: { creditLimit: limit } });
      const c = await tx.customer.findFirstOrThrow({ where: { tenantId: p.tenantId, id: customerId }, select: { id: true, name: true, creditLimit: true } });
      return this.view(c.id, c.name, c.creditLimit === null ? null : c.creditLimit.toString(), fromMicro(await customerBalance(tx, p.tenantId, c.id)));
    }, { action: 'CUSTOMER_CREDIT_LIMIT_SET', entityType: 'Customer', entityId: (r) => r.customerId, metadata: (r) => ({ creditLimit: r.creditLimit, balance: r.balance }) });
  }

  /** Everything that moved the customer's account, oldest first, with the running balance. */
  statement(tenantId: string, customerId: string, q: { from?: string; to?: string } = {}) {
    return this.db.run(tenantId, async (tx) => {
      const c = await tx.customer.findFirst({ where: { tenantId, id: customerId }, select: { id: true, name: true, creditLimit: true } });
      if (!c) throw new NotFoundException('Customer not found');
      const [sold, credited, paid, invoices] = await Promise.all([
        tx.salePayment.findMany({ where: { tenantId, method: 'ACCOUNT', sale: { customerId } }, select: { id: true, amount: true, sale: { select: { no: true, soldAt: true } } } }),
        tx.saleReturn.findMany({ where: { tenantId, refundMethod: 'ACCOUNT', sale: { customerId } }, select: { id: true, no: true, refundTotal: true, createdAt: true } }),
        tx.customerPayment.findMany({ where: { tenantId, customerId }, select: { id: true, no: true, amount: true, receivedAt: true, voidedAt: true } }),
        tx.invoice.findMany({ where: { tenantId, status: { notIn: ['DRAFT', 'VOID'] }, customerId }, select: { id: true, invoiceNumber: true, baseTotal: true, issuedAt: true } }),
      ]);
      const all: Entry[] = [
        ...invoices.map((x) => ({ id: x.id, at: x.issuedAt as Date, kind: 'SALE' as const, ref: x.invoiceNumber, amount: micro(x.baseTotal) })),
        ...sold.map((x) => ({ id: x.id, at: x.sale.soldAt, kind: 'SALE' as const, ref: x.sale.no, amount: micro(x.amount) })),
        ...credited.map((x) => ({ id: x.id, at: x.createdAt, kind: 'CREDIT_NOTE' as const, ref: x.no, amount: micro(x.refundTotal) })),
        ...paid.map((x) => ({ id: x.id, at: x.receivedAt, kind: 'PAYMENT' as const, ref: x.no, amount: micro(x.amount) })),
        ...paid.filter((x) => x.voidedAt).map((x) => ({ id: `${x.id}:void`, at: x.voidedAt as Date, kind: 'PAYMENT_VOIDED' as const, ref: x.no, amount: micro(x.amount) })),
      ];
      const rows = runningStatement(all);
      const from = q.from ? new Date(q.from).getTime() : null; const to = q.to ? new Date(q.to).getTime() : null;
      const shown = rows.filter((r) => (from === null || r.at.getTime() >= from) && (to === null || r.at.getTime() <= to));
      const opening = from === null ? 0n : (rows.filter((r) => r.at.getTime() < from).pop()?.balance ?? 0n);
      return {
        customerId: c.id, name: c.name, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString(), opening: fromMicro(opening), closing: fromMicro(rows.length ? rows[rows.length - 1].balance : 0n),
        entries: shown.map((r) => ({ id: r.id, date: r.at, kind: r.kind, ref: r.ref, debit: fromMicro(r.debit), credit: fromMicro(r.credit), balance: fromMicro(r.balance) })),
      };
    });
  }

  /** Who owes what, and for how long. Payments clear the oldest sales first. */
  ageing(tenantId: string, asOf?: string) {
    return this.db.run(tenantId, async (tx) => {
      const at = asOf ? new Date(asOf) : new Date();
      const owing: Array<{ id: string; name: string; balance: string }> = await tx.$queryRaw`
        SELECT c."id", c."name", customer_account_balance(c."tenantId", c."id")::text AS "balance" FROM "Customer" c
        WHERE c."tenantId" = ${tenantId} AND customer_account_balance(c."tenantId", c."id") > 0 ORDER BY c."name", c."id" LIMIT 500`;
      const sold = owing.length ? await tx.salePayment.findMany({ where: { tenantId, method: 'ACCOUNT', sale: { customerId: { in: owing.map((o) => o.id) }, soldAt: { lte: at } } }, select: { amount: true, sale: { select: { customerId: true, soldAt: true } } } }) : [];
      const billed = owing.length ? await tx.invoice.findMany({ where: { tenantId, status: { notIn: ['DRAFT', 'VOID'] }, customerId: { in: owing.map((o) => o.id) }, issuedAt: { lte: at } }, select: { customerId: true, baseTotal: true, issuedAt: true } }) : [];
      const totals = { current: 0n, days31to60: 0n, days61to90: 0n, over90: 0n, owed: 0n };
      const customers = owing.map((o) => {
        const bal = micro(o.balance);
        const a = ageing(sold.filter((s) => s.sale.customerId === o.id).map((s) => ({ at: s.sale.soldAt, amount: micro(s.amount) })).concat(billed.filter((i) => i.customerId === o.id).map((i) => ({ at: i.issuedAt as Date, amount: micro(i.baseTotal) }))), bal, at);
        totals.current += a.current; totals.days31to60 += a.days31to60; totals.days61to90 += a.days61to90; totals.over90 += a.over90; totals.owed += bal;
        return { customerId: o.id, name: o.name, owed: fromMicro(bal), current: fromMicro(a.current), days31to60: fromMicro(a.days31to60), days61to90: fromMicro(a.days61to90), over90: fromMicro(a.over90) };
      });
      return { asOf: at, customers, totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, fromMicro(v)])) };
    });
  }

  payments(tenantId: string, q: ListPaymentsDto = {}) {
    return this.db.run(tenantId, (tx) => tx.customerPayment.findMany({
      where: { tenantId, ...(q.customerId ? { customerId: q.customerId } : {}) }, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: q.take ?? 100, skip: q.skip ?? 0,
    }));
  }

  /** Records money received from a customer. It cannot be more than they owe: the account never goes into credit. */
  async receivePayment(p: TenantPrincipal, dto: ReceivePaymentDto) {
    const { tenantId, userId } = p;
    if (dto.reference && looksLikeCardNumber(dto.reference)) throw new BadRequestException('A payment reference must not contain a card number');
    if (dto.clientRef) {
      const prior = await this.db.run(tenantId, (tx) => tx.customerPayment.findFirst({ where: { tenantId, clientRef: dto.clientRef } }));
      if (prior) return prior;
    }
    const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
    if (receivedAt.getTime() > Date.now() + DAY_MS) throw new BadRequestException('The payment date cannot be in the future');
    try {
      return await this.db.runAudited(tenantId, userId, async (tx) => {
        const customer = await tx.customer.findFirst({ where: { tenantId, id: dto.customerId }, select: { id: true } });
        if (!customer) throw new NotFoundException('Customer not found');
        const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } });
        if (!tenant) throw new NotFoundException('Company not found');
        const currency = await tx.currency.findUnique({ where: { code: tenant.baseCurrencyCode }, select: { decimalPlaces: true } });
        const dp = currency?.decimalPlaces ?? 2;
        const amount = micro(dto.amount);
        if (amount % 10n ** BigInt(6 - Math.min(6, dp)) !== 0n) throw new BadRequestException(`An amount cannot be smaller than the currency's smallest unit`);
        const branch = dto.branchId
          ? await tx.branch.findFirst({ where: { tenantId, id: dto.branchId, isActive: true }, select: { id: true } })
          : await tx.branch.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
        if (!branch) throw new BadRequestException(dto.branchId ? 'Branch not found or switched off' : 'The company has no active branch');
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${tenantId}:${customer.id}`}))`;
        if (dto.clientRef) {
          const again = await tx.customerPayment.findFirst({ where: { tenantId, clientRef: dto.clientRef } });
          if (again) return again;
        }
        const owed = await customerBalance(tx, tenantId, customer.id);
        if (amount > owed) throw new BadRequestException(`The customer owes ${show(owed > 0n ? owed : 0n, dp)}: a payment cannot be more than that`);
        const no = (await this.numbers.issue(tx, tenantId, 'CUSTOMER_PAYMENT')).number;
        return tx.customerPayment.create({
          data: { tenantId, no, clientRef: dto.clientRef ?? null, customerId: customer.id, branchId: branch.id, method: dto.method as any, currencyCode: tenant.baseCurrencyCode, amount: D(amount), reference: dto.reference?.trim() || null, receivedAt, receivedBy: userId },
        });
      }, { action: 'CUSTOMER_PAYMENT_RECEIVED', entityType: 'CustomerPayment', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, customerId: r.customerId, method: r.method, amount: r.amount.toString() }) });
    } catch (e) {
      if (isUnique(e) && dto.clientRef) throw new ConflictException('That clientRef is already used');
      throw e;
    }
  }

  /** A payment recorded by mistake. The customer owes it again. If it was already booked, it shows on the accounting attention list until its journal is reversed. */
  async voidCustomerPayment(p: TenantPrincipal, id: string, reason: string) {
    return this.db.runAudited(p.tenantId, p.userId, async (tx) => {
      const pay = await tx.customerPayment.findFirst({ where: { tenantId: p.tenantId, id }, select: { id: true, customerId: true } });
      if (!pay) throw new NotFoundException('Payment not found');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`custcredit:${p.tenantId}:${pay.customerId}`}))`;
      const done = await tx.customerPayment.updateMany({ where: { tenantId: p.tenantId, id, voidedAt: null }, data: { voidedAt: new Date(), voidedBy: p.userId, voidReason: reason.trim() } });
      if (done.count !== 1) throw new ConflictException('This payment is already voided');
      return tx.customerPayment.findFirstOrThrow({ where: { tenantId: p.tenantId, id } });
    }, { action: 'CUSTOMER_PAYMENT_VOIDED', entityType: 'CustomerPayment', entityId: (r) => r.id, metadata: (r) => ({ no: r.no, amount: r.amount.toString(), reason: r.voidReason }) });
  }
}

