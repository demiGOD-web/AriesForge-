import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { DocumentNumberService } from '../numbering/document-number.service';
import { fromMicro, micro } from '../sync/sync-count.parse';
import { DOCUMENT_KEYS } from '../numbering/document-keys';
import { MissingRole, Plan, PlannedLine, Role, planCustomerPayment, planFuel, FUEL_PAID_WITH, planInvoice, planOverhead, planPayroll, planPayrollPayment, planReceipt, planSession, planStockValue, planSupplierInvoice, planSupplierPayment, rateToE12, times, toBase } from './posting-math';
import { dayText } from './accounting-setup.service';

const D = (n: bigint) => new Prisma.Decimal(fromMicro(n));
const DAY_MS = 86_400_000;
const isUnique = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: string }).code === 'P2002';

export const SOURCE_TYPES = ['TILL_SESSION', 'GOODS_RECEIPT', 'SUPPLIER_INVOICE', 'SUPPLIER_PAYMENT', 'PAYROLL_RUN', 'PAYROLL_PAYMENT', 'STOCK_MOVEMENT', 'PRODUCTION_RUN', 'CUSTOMER_PAYMENT', 'INVOICE', 'FUEL_LOG'] as const;
type SourceType = (typeof SOURCE_TYPES)[number];
type Doc = { type: SourceType; id: string; no: string; at: Date };
/** Stock leaving for a sale, a return, a production run or a transfer is already covered by that document. Everything else that takes stock out is a write-off. */
const COVERED_KEYS = ['SALE', 'RETURN', 'PRODUCTION_RUN', 'STOCK_TRANSFER', 'GOODS_RECEIPT'] as const;

/**
 * Turns finished documents into journals. Run on request, never inside a sale or a receipt, so a missing account
 * can never stop a till or a warehouse. One journal per document: a unique key in the database makes a second one impossible.
 */
@Injectable()
export class PostingService {
  constructor(private readonly db: TenantPrismaService, private readonly numbers: DocumentNumberService) {}

  async pending(tenantId: string, limit = 500) {
    return this.db.run(tenantId, tx => this.findPending(tx, tenantId, limit));
  }

  private async findPending(tx: any, tenantId: string, limit: number): Promise<Doc[]> {
    const posted = await tx.journalEntry.findMany({ where: { tenantId, sourceType: { in: [...SOURCE_TYPES] } }, select: { sourceType: true, sourceId: true } });
    const done = (t: SourceType) => ({ notIn: posted.filter((j: any) => j.sourceType === t).map((j: any) => j.sourceId) as string[] });
    const busy = { OR: [{ sales: { some: {} } }, { returns: { some: {} } }, { cashMovements: { some: {} } }, { counts: { some: { difference: { not: 0 } } } }] };
    // The default prefixes and whatever the company has set them to now (a company can rename a series).
    const own = await tx.documentSequence.findMany({ where: { tenantId, key: { in: [...COVERED_KEYS] } }, select: { prefix: true } });
    const prefixes = [...new Set<string>([...COVERED_KEYS.map(k => DOCUMENT_KEYS[k].prefix), ...own.map((x: any) => x.prefix)])];
    const writeOff = { OR: [{ movementType: 'ADJUSTMENT' }, { movementType: 'ISSUE', OR: [{ reference: null }, { NOT: { OR: prefixes.map(p => ({ reference: { startsWith: p } })) } }] }] };
    const [sessions, receipts, invoices, payments, runs, paidRuns, moves, productions, received, invoiced, fuel] = await Promise.all([
      tx.tillSession.findMany({ where: { tenantId, status: 'CLOSED', closedAt: { not: null }, id: done('TILL_SESSION'), ...busy }, select: { id: true, no: true, closedAt: true }, orderBy: { closedAt: 'asc' }, take: limit }),
      tx.goodsReceipt.findMany({ where: { tenantId, id: done('GOODS_RECEIPT') }, select: { id: true, no: true, receivedAt: true }, orderBy: { receivedAt: 'asc' }, take: limit }),
      tx.supplierInvoice.findMany({ where: { tenantId, status: { in: ['APPROVED', 'PARTIALLY_PAID', 'PAID'] }, id: done('SUPPLIER_INVOICE') }, select: { id: true, invoiceNumber: true, invoiceDate: true }, orderBy: { invoiceDate: 'asc' }, take: limit }),
      tx.supplierPayment.findMany({ where: { tenantId, id: done('SUPPLIER_PAYMENT') }, select: { id: true, paymentReference: true, paymentDate: true }, orderBy: { paymentDate: 'asc' }, take: limit }),
      tx.payrollRun.findMany({ where: { tenantId, status: { in: ['APPROVED', 'PAID'] }, id: done('PAYROLL_RUN') }, select: { id: true, runNumber: true, periodEnd: true }, orderBy: { periodEnd: 'asc' }, take: limit }),
      tx.payrollRun.findMany({ where: { tenantId, status: 'PAID', id: done('PAYROLL_PAYMENT') }, select: { id: true, runNumber: true, paidAt: true, periodEnd: true }, orderBy: { periodEnd: 'asc' }, take: limit }),
      tx.stockMovement.findMany({ where: { tenantId, id: done('STOCK_MOVEMENT'), ...writeOff }, select: { id: true, reference: true, movementType: true, occurredAt: true }, orderBy: { occurredAt: 'asc' }, take: limit }),
      tx.productionRun.findMany({ where: { tenantId, otherCost: { gt: 0 }, id: done('PRODUCTION_RUN') }, select: { id: true, no: true, producedAt: true }, orderBy: { producedAt: 'asc' }, take: limit }),
      tx.customerPayment.findMany({ where: { tenantId, voidedAt: null, id: done('CUSTOMER_PAYMENT') }, select: { id: true, no: true, receivedAt: true }, orderBy: { receivedAt: 'asc' }, take: limit }),
      tx.invoice.findMany({ where: { tenantId, status: { notIn: ['DRAFT', 'VOID'] }, issuedAt: { not: null }, id: done('INVOICE') }, select: { id: true, invoiceNumber: true, issuedAt: true }, orderBy: { issuedAt: 'asc' }, take: limit }),
      tx.fuelLog.findMany({ where: { tenantId, status: 'APPROVED', cost: { gt: 0 }, id: done('FUEL_LOG') }, select: { id: true, decidedAt: true }, orderBy: { decidedAt: 'asc' }, take: limit }),
    ]);
    const out: Doc[] = [
      ...sessions.map((x: any) => ({ type: 'TILL_SESSION', id: x.id, no: x.no, at: x.closedAt })),
      ...receipts.map((x: any) => ({ type: 'GOODS_RECEIPT', id: x.id, no: x.no, at: x.receivedAt })),
      ...invoices.map((x: any) => ({ type: 'SUPPLIER_INVOICE', id: x.id, no: x.invoiceNumber, at: x.invoiceDate })),
      ...payments.map((x: any) => ({ type: 'SUPPLIER_PAYMENT', id: x.id, no: x.paymentReference, at: x.paymentDate })),
      ...runs.map((x: any) => ({ type: 'PAYROLL_RUN', id: x.id, no: x.runNumber, at: x.periodEnd })),
      ...paidRuns.map((x: any) => ({ type: 'PAYROLL_PAYMENT', id: x.id, no: x.runNumber, at: x.paidAt ?? x.periodEnd })),
      ...moves.map((x: any) => ({ type: 'STOCK_MOVEMENT', id: x.id, no: x.reference || (x.movementType === 'ISSUE' ? 'Write-off' : 'Adjustment'), at: x.occurredAt })),
      ...productions.map((x: any) => ({ type: 'PRODUCTION_RUN', id: x.id, no: x.no, at: x.producedAt })),
      ...invoiced.map((x: any) => ({ type: 'INVOICE', id: x.id, no: x.invoiceNumber, at: x.issuedAt })),
      ...received.map((x: any) => ({ type: 'CUSTOMER_PAYMENT', id: x.id, no: x.no, at: x.receivedAt })),
      ...fuel.map((x: any) => ({ type: 'FUEL_LOG', id: x.id, no: 'Fuel', at: x.decidedAt })),
    ];
    // Same day: bills before payments, and a payroll run before its payment, so the books never show a payment before the debt.
    const rank = (t: SourceType) => SOURCE_TYPES.indexOf(t);
    return out.sort((a, b) => a.at.getTime() - b.at.getTime() || rank(a.type) - rank(b.type)).slice(0, limit);
  }

  /** Things that were posted and have since changed in a way the books do not know about: a voided supplier invoice still counted as owed. Reverse its journal. */
  attention(tenantId: string) {
    return this.db.run(tenantId, async tx => {
      const [voided, voidedPays] = await Promise.all([
        tx.supplierInvoice.findMany({ where: { tenantId, status: 'VOID' }, select: { id: true, invoiceNumber: true }, take: 2000 }),
        tx.customerPayment.findMany({ where: { tenantId, voidedAt: { not: null } }, select: { id: true, no: true }, take: 2000 }),
      ]);
      const out: Array<{ type: string; no: string; journalId: string; journalNumber: string; problem: string }> = [];
      const gone = await tx.invoice.findMany({ where: { tenantId, status: 'VOID', issuedAt: { not: null } }, select: { id: true, invoiceNumber: true }, take: 2000 });
      if (gone.length) {
        const js = await tx.journalEntry.findMany({ where: { tenantId, sourceType: 'INVOICE', sourceId: { in: gone.map((v: any) => v.id) }, status: 'POSTED' }, select: { id: true, journalNumber: true, sourceId: true } });
        const by = new Map<string, any>(gone.map((v: any) => [v.id, v]));
        for (const j of js) out.push({ type: 'INVOICE', no: by.get(j.sourceId as string).invoiceNumber, journalId: j.id, journalNumber: j.journalNumber, problem: 'The invoice was voided after it was posted: reverse this journal' });
      }
      if (voided.length) {
        const js = await tx.journalEntry.findMany({ where: { tenantId, sourceType: 'SUPPLIER_INVOICE', sourceId: { in: voided.map((v: any) => v.id) }, status: 'POSTED' }, select: { id: true, journalNumber: true, sourceId: true } });
        const by = new Map<string, any>(voided.map((v: any) => [v.id, v]));
        for (const j of js) out.push({ type: 'SUPPLIER_INVOICE', no: by.get(j.sourceId as string).invoiceNumber, journalId: j.id, journalNumber: j.journalNumber, problem: 'The invoice was voided after it was posted: reverse this journal' });
      }
      if (voidedPays.length) {
        const js = await tx.journalEntry.findMany({ where: { tenantId, sourceType: 'CUSTOMER_PAYMENT', sourceId: { in: voidedPays.map((v: any) => v.id) }, status: 'POSTED' }, select: { id: true, journalNumber: true, sourceId: true } });
        const by = new Map<string, any>(voidedPays.map((v: any) => [v.id, v]));
        for (const j of js) out.push({ type: 'CUSTOMER_PAYMENT', no: by.get(j.sourceId as string).no, journalId: j.id, journalNumber: j.journalNumber, problem: 'The customer payment was voided after it was posted: reverse this journal' });
      }
      return out;
    });
  }

  /** Posts up to `limit` waiting documents, each in its own transaction, so one problem never holds up the rest. */
  async postPending(tenantId: string, userId: string, limit = 100) {
    const docs = await this.db.run(tenantId, tx => this.findPending(tx, tenantId, limit));
    const posted: Array<{ type: string; no: string; journalNumber: string }> = [];
    const skipped: Array<{ type: string; no: string; reason: string }> = [];
    for (const doc of docs) {
      try {
        const j = await this.db.runAudited(tenantId, userId, tx => this.postOne(tx, tenantId, userId, doc), this.auditOf(doc));
        posted.push({ type: doc.type, no: doc.no, journalNumber: j.journalNumber });
      } catch (e) {
        const reason = this.whyNot(e);
        if (reason !== null) skipped.push({ type: doc.type, no: doc.no, reason });
      }
    }
    return { posted, skipped, waiting: Math.max(0, docs.length - posted.length - skipped.length) };
  }

  private auditOf(doc: Doc) {
    return {
      action: 'JOURNAL_AUTO_POSTED', entityType: 'JournalEntry', entityId: (r: any) => r.id as string,
      metadata: (r: any) => ({ journalNumber: r.journalNumber, sourceType: doc.type, sourceId: doc.id, documentNo: doc.no, total: r.total, unitsWithoutCost: r.lessCost, roundingMicro: r.rounding }),
    };
  }

  /** Why a document could not be posted, in words; null when someone else has just posted it. */
  private whyNot(e: unknown): string | null {
    if (isUnique(e)) return null;
    if (e instanceof MissingRole) return `Set an account for ${e.role} first (POST /accounting/chart/seed adds a standard set)`;
    if (e instanceof BadRequestException) return String(e.message);
    throw e;
  }

  /** The journal number of each of these fuel entries that is already in the books. */
  fuelJournals(tenantId: string, ids: string[]): Promise<Map<string, string>> {
    return this.db.run(tenantId, async tx => {
      const rows = ids.length ? await tx.journalEntry.findMany({ where: { tenantId, sourceType: 'FUEL_LOG', sourceId: { in: ids } }, select: { sourceId: true, journalNumber: true } }) : [];
      return new Map<string, string>(rows.map((j: any) => [j.sourceId, j.journalNumber]));
    });
  }

  /** Posts one approved fuel entry. Safe to call again: an entry is only ever booked once. */
  async postFuel(tenantId: string, userId: string, id: string): Promise<{ journalNumber?: string; reason?: string }> {
    const log = await this.db.run(tenantId, tx => tx.fuelLog.findFirst({ where: { tenantId, id, status: 'APPROVED' }, select: { decidedAt: true, cost: true } }));
    if (!log) return { reason: 'Only an approved entry can be posted' };
    if (micro(log.cost) <= 0n) return { reason: 'There is no cost to post' };
    const have = (await this.fuelJournals(tenantId, [id])).get(id);
    if (have) return { journalNumber: have };
    const doc: Doc = { type: 'FUEL_LOG', id, no: 'Fuel', at: log.decidedAt as Date };
    try {
      const j = await this.db.runAudited(tenantId, userId, tx => this.postOne(tx, tenantId, userId, doc), this.auditOf(doc));
      return { journalNumber: j.journalNumber };
    } catch (e) {
      const reason = this.whyNot(e);
      return reason !== null ? { reason } : { journalNumber: (await this.fuelJournals(tenantId, [id])).get(id) };
    }
  }

  private async postOne(tx: any, tenantId: string, userId: string, doc: Doc) {
    const [tenant, maps, setting] = await Promise.all([
      tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } }),
      tx.accountMapping.findMany({ where: { tenantId } }),
      tx.accountingSetting.findFirst({ where: { tenantId } }),
    ]);
    const accounts: Partial<Record<Role, string>> = {};
    for (const m of maps) accounts[m.role as Role] = m.accountId;
    let plan: Plan, branchId: string, description: string;
    switch (doc.type) {
      case 'TILL_SESSION': ({ plan, branchId, description } = await this.session(tx, tenantId, doc, accounts)); break;
      case 'GOODS_RECEIPT': ({ plan, branchId, description } = await this.receipt(tx, tenantId, doc, accounts)); break;
      case 'SUPPLIER_INVOICE': ({ plan, branchId, description } = await this.supplierInvoice(tx, tenantId, doc, accounts)); break;
      case 'SUPPLIER_PAYMENT': ({ plan, branchId, description } = await this.supplierPayment(tx, tenantId, doc, accounts)); break;
      case 'PAYROLL_RUN': case 'PAYROLL_PAYMENT': ({ plan, branchId, description } = await this.payroll(tx, tenantId, doc, accounts)); break;
      case 'STOCK_MOVEMENT': ({ plan, branchId, description } = await this.stockMovement(tx, tenantId, doc, accounts)); break;
      case 'PRODUCTION_RUN': ({ plan, branchId, description } = await this.production(tx, tenantId, doc, accounts)); break;
      case 'INVOICE': ({ plan, branchId, description } = await this.invoice(tx, tenantId, doc, accounts)); break;
      case 'CUSTOMER_PAYMENT': ({ plan, branchId, description } = await this.customerPayment(tx, tenantId, doc, accounts)); break;
      case 'FUEL_LOG': ({ plan, branchId, description } = await this.fuel(tx, tenantId, doc, accounts)); break;
    }
    if (plan.lines.length < 2) throw new BadRequestException('Nothing to post: the amounts cancel out');
    // A document finished in a closed period is booked on the first open day, and says so.
    let at = doc.at;
    const locked: Date | null = setting?.lockedThrough ?? null;
    if (locked && at.getTime() < locked.getTime() + DAY_MS) {
      at = new Date(locked.getTime() + DAY_MS);
      description += ` (finished ${dayText(doc.at)}, booked late because that period is closed)`;
    }
    const base = tenant.baseCurrencyCode as string;
    const number = (await this.numbers.issue(tx, tenantId, 'JOURNAL')).number;
    const entry = await tx.journalEntry.create({ data: { tenantId, branchId, journalNumber: number, transactionDate: at, description, reference: doc.no, sourceType: doc.type, sourceId: doc.id, createdBy: userId } });
    await tx.journalLine.createMany({ data: plan.lines.map((l: PlannedLine) => ({ tenantId, journalEntryId: entry.id, accountId: l.accountId, description: l.description, debit: D(l.debit), credit: D(l.credit), currencyCode: base, exchangeRateToBase: new Prisma.Decimal(1), baseDebit: D(l.debit), baseCredit: D(l.credit) })) });
    const done = await tx.journalEntry.updateMany({ where: { id: entry.id, tenantId, status: 'DRAFT' }, data: { status: 'POSTED', postedAt: new Date(), postedBy: userId } });
    if (done.count !== 1) throw new BadRequestException('The journal could not be posted');
    return { id: entry.id, journalNumber: number, total: fromMicro(plan.total), lessCost: plan.lessCost, rounding: plan.rounding.toString() };
  }

  private async session(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const s = await tx.tillSession.findFirst({ where: { tenantId, id: doc.id, status: 'CLOSED' }, include: {
      till: { include: { warehouse: { select: { branchId: true } } } },
      counts: true, cashMovements: true,
      sales: { include: { lines: true, payments: true } },
      returns: { include: { lines: { include: { saleLine: true } }, sale: { select: { exchangeRateToBase: true } } } },
    } });
    if (!s) throw new BadRequestException('The till session is not closed');
    const fx = (v: unknown) => rateToE12(v as any);
    const sessionFx = s.sales.length ? fx(s.sales[0].exchangeRateToBase) : s.returns.length ? fx(s.returns[0].sale.exchangeRateToBase) : 1_000_000_000_000n;
    const plan = planSession({
      sessionFxE12: sessionFx,
      sales: s.sales.map((x: any) => ({ fxE12: fx(x.exchangeRateToBase), payments: x.payments.map((p: any) => ({ method: p.method, amount: micro(p.amount) })), lines: x.lines.map((l: any) => ({ net: micro(l.lineNet), tax: micro(l.taxAmount), quantity: micro(l.quantity), unitCost: l.unitCost === null ? null : micro(l.unitCost) })) })),
      returns: s.returns.map((r: any) => ({ fxE12: fx(r.sale.exchangeRateToBase), refundMethod: r.refundMethod, lines: r.lines.map((l: any) => ({ amount: micro(l.amount), lineTotal: micro(l.saleLine.lineTotal), lineTax: micro(l.saleLine.taxAmount), quantity: micro(l.quantity), unitCost: l.saleLine.unitCost === null ? null : micro(l.saleLine.unitCost), restock: l.disposition === 'RESTOCK' })) })),
      counts: s.counts.map((c: any) => ({ method: c.method, difference: micro(c.difference) })),
      movements: s.cashMovements.map((m: any) => ({ kind: m.kind, amount: micro(m.amount) })),
    }, accounts);
    return { plan, branchId: s.till.warehouse.branchId as string, description: `Till session ${s.no}, ${s.till.code}` };
  }

  private async receipt(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const r = await tx.goodsReceipt.findFirst({ where: { tenantId, id: doc.id }, include: { lines: true, warehouse: { select: { branchId: true } } } });
    if (!r) throw new BadRequestException('The goods receipt was not found');
    const plan = planReceipt(r.lines.map((l: any) => ({ quantity: micro(l.quantity), unitCost: micro(l.unitCost) })), accounts);
    return { plan, branchId: r.warehouse.branchId as string, description: `Goods receipt ${r.no}` };
  }
  private async firstBranch(tx: any, tenantId: string): Promise<string> {
    const b = await tx.branch.findFirst({ where: { tenantId, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (!b) throw new BadRequestException('The company has no active branch to book this under');
    return b.id;
  }
  private async orderBranch(tx: any, tenantId: string, purchaseOrderId: string | null): Promise<string> {
    if (purchaseOrderId) { const po = await tx.purchaseOrder.findFirst({ where: { tenantId, id: purchaseOrderId }, select: { branchId: true } }); if (po) return po.branchId; }
    return this.firstBranch(tx, tenantId);
  }

  private async supplierInvoice(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const i = await tx.supplierInvoice.findFirst({ where: { tenantId, id: doc.id, status: { in: ['APPROVED', 'PARTIALLY_PAID', 'PAID'] } }, include: { supplier: { select: { name: true } } } });
    if (!i) throw new BadRequestException('The supplier invoice is not approved');
    const fx = rateToE12(i.exchangeRateToBase);
    const plan = planSupplierInvoice({ subtotalBase: toBase(micro(i.subtotal), fx), taxBase: toBase(micro(i.taxAmount), fx), totalBase: micro(i.baseTotal) }, accounts);
    return { plan, branchId: await this.orderBranch(tx, tenantId, i.purchaseOrderId), description: `Supplier invoice ${i.invoiceNumber} from ${i.supplier.name}` };
  }

  private async supplierPayment(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const p = await tx.supplierPayment.findFirst({ where: { tenantId, id: doc.id }, include: { invoice: { select: { exchangeRateToBase: true, purchaseOrderId: true, invoiceNumber: true } }, supplier: { select: { name: true } } } });
    if (!p) throw new BadRequestException('The supplier payment was not found');
    const plan = planSupplierPayment({ amount: micro(p.amount), invoiceFxE12: rateToE12(p.invoice.exchangeRateToBase), baseAmount: micro(p.baseAmount) }, accounts);
    return { plan, branchId: await this.orderBranch(tx, tenantId, p.invoice.purchaseOrderId), description: `Payment ${p.paymentReference} to ${p.supplier.name} for invoice ${p.invoice.invoiceNumber}` };
  }

  private async payroll(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const r = await tx.payrollRun.findFirst({ where: { tenantId, id: doc.id, status: doc.type === 'PAYROLL_PAYMENT' ? 'PAID' : { in: ['APPROVED', 'PAID'] } }, include: { lines: true } });
    if (!r) throw new BadRequestException('The payroll run is not in the right state');
    if (doc.type === 'PAYROLL_PAYMENT') return { plan: planPayrollPayment(micro(r.baseNetTotal), accounts), branchId: r.branchId as string, description: `Payroll ${r.runNumber} paid` };
    const sum = (t: string) => r.lines.filter((l: any) => l.lineType === t).reduce((a: bigint, l: any) => a + micro(l.baseAmount), 0n);
    const plan = planPayroll({ earnings: sum('EARNING'), deductions: sum('DEDUCTION'), employer: sum('EMPLOYER_CONTRIBUTION') }, accounts);
    return { plan, branchId: r.branchId as string, description: `Payroll ${r.runNumber}` };
  }

  private async stockMovement(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const m = await tx.stockMovement.findFirst({ where: { tenantId, id: doc.id }, include: { warehouse: { select: { branchId: true, name: true } }, product: { select: { name: true, costPrice: true } } } });
    if (!m) throw new BadRequestException('The stock movement was not found');
    const cost = m.unitCost ?? m.product.costPrice;
    if (cost === null || cost === undefined) throw new BadRequestException(`No cost is recorded for ${m.product.name}; set the item's cost price, then post again`);
    const plan = planStockValue(times(micro(m.quantity), micro(cost)), m.movementType === 'ISSUE' ? 'LOSS' : 'GAIN', accounts);
    return { plan, branchId: m.warehouse.branchId as string, description: `${m.movementType === 'ISSUE' ? 'Stock written off' : 'Stock adjustment'}: ${m.product.name} at ${m.warehouse.name}${m.reference ? ` (${m.reference})` : ''}` };
  }

  private async invoice(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const i = await tx.invoice.findFirst({ where: { tenantId, id: doc.id, status: { notIn: ['DRAFT', 'VOID'] } }, include: { customer: { select: { name: true } } } });
    if (!i) throw new BadRequestException('The invoice was not found or is not issued');
    return { plan: planInvoice({ net: micro(i.baseSubtotal), tax: micro(i.baseTaxAmount) }, accounts), branchId: i.branchId as string, description: `Invoice ${i.invoiceNumber} to ${i.customer.name}` };
  }

  private async customerPayment(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const r = await tx.customerPayment.findFirst({ where: { tenantId, id: doc.id, voidedAt: null }, include: { customer: { select: { name: true } } } });
    if (!r) throw new BadRequestException('The customer payment was not found or was voided');
    return { plan: planCustomerPayment({ method: r.method, amount: micro(r.amount) }, accounts), branchId: r.branchId as string, description: `Payment ${r.no} from ${r.customer.name}` };
  }

  private async fuel(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const f = await tx.fuelLog.findFirst({ where: { tenantId, id: doc.id, status: 'APPROVED' }, include: { vehicle: { select: { name: true } } } });
    if (!f) throw new BadRequestException('The fuel entry is not approved');
    const paid = FUEL_PAID_WITH[String(f.paidWith ?? '').trim().toLowerCase()];
    if (!paid) throw new BadRequestException('This entry does not say whether cash, bank or the owner paid; record its journal by hand');
    return { plan: planFuel(micro(f.cost), paid, accounts), branchId: await this.firstBranch(tx, tenantId), description: `Fuel and transport: ${f.vehicle.name}, ${f.litres} L` };
  }

  private async production(tx: any, tenantId: string, doc: Doc, accounts: Partial<Record<Role, string>>) {
    const r = await tx.productionRun.findFirst({ where: { tenantId, id: doc.id }, include: { warehouse: { select: { branchId: true } } } });
    if (!r) throw new BadRequestException('The production run was not found');
    return { plan: planOverhead(micro(r.otherCost), accounts), branchId: r.warehouse.branchId as string, description: `Production run ${r.no}: cost added besides materials` };
  }
}
