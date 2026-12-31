import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FinanceDataset } from './engine';

/** Thin tenant-scoped repository. Caller supplies a transaction obtained from TenantPrismaService.run. */
export async function loadFinanceDataset(tx: any, tenantId: string, from: Date, to: Date): Promise<FinanceDataset> {
  const [tenant, accounts, journalEntries, invoices, invoiceItems, supplierInvoices, supplierPayments, stockMovements, bankTransactions, bankAccounts, exchangeRates, taxConfigurations, approvals, currencies] = await Promise.all([
    tx.tenant.findUnique({ where: { id: tenantId }, select: { baseCurrencyCode: true } }),
    tx.account.findMany({ where: { tenantId }, select: { id:true,code:true,name:true,type:true,currencyCode:true }, take:1001 }),
    tx.journalEntry.findMany({ where: { tenantId, status:'POSTED', transactionDate:{ lte:to } }, include: { branch:{select:{id:true,name:true,timeZone:true}}, lines: { select:{ id:true,accountId:true,debit:true,credit:true,baseDebit:true,baseCredit:true,currencyCode:true,exchangeRateToBase:true } } }, orderBy:{ transactionDate:'asc' }, take:20001 }),
    tx.invoice.findMany({ where:{ tenantId, status:{ notIn:['DRAFT','VOID'] }, issueDate:{ gte:from, lte:to } }, select:{ id:true,branchId:true,customerId:true,invoiceNumber:true,status:true,issueDate:true,currencyCode:true,baseCurrencyCode:true,subtotal:true,taxAmount:true,total:true,baseTotal:true,customer:{select:{name:true}},branch:{select:{countryCode:true,name:true}} }, take:10001 }),
    tx.invoiceItem.findMany({ where:{ tenantId, invoice:{ status:{notIn:['DRAFT','VOID']}, issueDate:{gte:from,lte:to} } }, select:{ id:true,invoiceId:true,productId:true,productName:true,quantity:true,unitPrice:true,lineTotal:true,invoice:{select:{id:true,invoiceNumber:true,issueDate:true,currencyCode:true,exchangeRateToBase:true,customerId:true}},product:{select:{id:true,name:true,costPrice:true}} }, take:20001 }),
    tx.supplierInvoice.findMany({ where:{ tenantId, invoiceDate:{gte:from,lte:to}, status:{notIn:['DRAFT','VOID']} }, select:{id:true,supplierId:true,invoiceNumber:true,invoiceDate:true,total:true,baseTotal:true,amountPaid:true,status:true,supplier:{select:{name:true}}}, take:10001 }),
    tx.supplierPayment.findMany({ where:{tenantId,paymentDate:{gte:from,lte:to}},select:{id:true,supplierId:true,supplierInvoiceId:true,paymentReference:true,paymentDate:true,amount:true,baseAmount:true,currencyCode:true},take:10001 }),
    tx.stockMovement.findMany({ where:{tenantId,occurredAt:{lte:to}},select:{id:true,warehouseId:true,productId:true,movementType:true,quantity:true,unitCost:true,occurredAt:true,product:{select:{id:true,name:true,sku:true,costPrice:true}},warehouse:{select:{id:true,name:true}}},take:30001 }),
    tx.bankTransaction.findMany({where:{tenantId,transactionDate:{gte:from,lte:to}},select:{id:true,transactionDate:true,description:true,amount:true,currencyCode:true,status:true,matchedJournalEntryId:true,bankAccount:{select:{id:true,accountId:true,name:true}}},take:10001}),
    tx.bankAccount.findMany({where:{tenantId,isActive:true},select:{id:true,accountId:true,name:true,currencyCode:true},take:1001}),
    tx.exchangeRate.findMany({where:{tenantId,effectiveAt:{lte:to}},select:{id:true,fromCurrencyCode:true,toCurrencyCode:true,rate:true,effectiveAt:true,source:true},orderBy:{effectiveAt:'asc'},take:5001}),
    tx.taxConfiguration.findMany({where:{tenantId,isActive:true,effectiveFrom:{lte:to},OR:[{effectiveTo:null},{effectiveTo:{gte:from}}]},select:{id:true,countryCode:true,taxCode:true,taxType:true,rate:true,effectiveFrom:true,effectiveTo:true},take:5001}),
    tx.approvalRequest.findMany({where:{tenantId,status:'APPROVED',decisionAt:{gte:from,lte:to}},select:{id:true,entityType:true,entityId:true,requestedBy:true,decisionBy:true,decisionAt:true,status:true},take:10001}),
    tx.currency.findMany({select:{code:true,decimalPlaces:true}}),
  ]);
  if (!tenant) throw new ForbiddenException('Company finance context is unavailable');
  const caps:any={accounts:1000,bankAccounts:1000,journalEntries:20000,invoices:10000,invoiceItems:20000,supplierInvoices:10000,supplierPayments:10000,stockMovements:30000,bankTransactions:10000,exchangeRates:5000,taxConfigurations:5000,approvals:10000};
  for(const [key,limit] of Object.entries(caps)) if((({accounts,bankAccounts,journalEntries,invoices,invoiceItems,supplierInvoices,supplierPayments,stockMovements,bankTransactions,exchangeRates,taxConfigurations,approvals} as any)[key]||[]).length>Number(limit)) throw new BadRequestException(`Finance review stopped safely: ${key} exceeds the ${limit} record analysis limit. Narrow the date range.`);
  return { baseCurrencyCode:tenant.baseCurrencyCode,accounts,journalEntries,invoices,invoiceItems,supplierInvoices,supplierPayments,stockMovements,bankTransactions,bankAccounts,exchangeRates,taxConfigurations,approvals,currencies };
}

export async function loadLedgerDataset(tx: any, tenantId: string, asOf: Date): Promise<FinanceDataset> {
  const [tenant, accounts, journalEntries] = await Promise.all([
    tx.tenant.findUnique({where:{id:tenantId},select:{baseCurrencyCode:true}}),
    tx.account.findMany({where:{tenantId},select:{id:true,code:true,name:true,type:true,currencyCode:true},take:1001}),
    tx.journalEntry.findMany({where:{tenantId,status:'POSTED',transactionDate:{lte:asOf}},include:{branch:{select:{id:true,name:true,timeZone:true}},lines:{select:{id:true,accountId:true,debit:true,credit:true,baseDebit:true,baseCredit:true,currencyCode:true,exchangeRateToBase:true}}},orderBy:{transactionDate:'asc'},take:20001}),
  ]);
  if(!tenant) throw new ForbiddenException('Company finance context is unavailable');
  if(accounts.length>1000) throw new BadRequestException('Ledger review stopped safely: more than 1,000 accounts are in scope. Narrow or archive the chart of accounts.');
  if(journalEntries.length>20000) throw new BadRequestException('Ledger review stopped safely: more than 20,000 posted journal entries are in scope. Narrow the date range.');
  return {baseCurrencyCode:tenant.baseCurrencyCode,accounts,journalEntries,invoices:[],invoiceItems:[],supplierInvoices:[],supplierPayments:[],stockMovements:[],bankTransactions:[],bankAccounts:[],exchangeRates:[],taxConfigurations:[],approvals:[],currencies:[]};
}
