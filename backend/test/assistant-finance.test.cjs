const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const engine = loadTs('src/assistant/finance/engine.ts');
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/finance',name+'.json'),'utf8'));
const period = { from:new Date('2025-10-01T00:00:00.000Z'), to:new Date('2026-02-01T00:00:00.000Z') };

test('finance fixture: clean books produce no findings and disclose unavailable checks', () => {
  const result=engine.runFinanceChecks(fixture('clean'),period);
  assert.deepEqual(result.findings,[]);
  assert.ok(result.coverage.checksSkipped.some(x=>x.id==='JE_IN_CLOSED_PERIOD'));
  assert.ok(result.coverage.checksSkipped.some(x=>x.id==='TAX_MISMATCH'));
  assert.match(result.coverage.note,/review aid, not an audit/i);
  assert.equal(result.coverage.checksTotal,19);
});

test('finance fixture: seeded core errors produce the exact expected finding IDs', () => {
  const result=engine.runFinanceChecks(fixture('seeded-core-errors'),period);
  assert.deepEqual(result.findings.map(x=>x.id),[
    'JE_UNBALANCED','TB_NOT_ZERO','BS_EQUATION','JE_BACKDATED','DUPLICATE_INVOICE','INVOICE_NUMBER_GAP','NEGATIVE_STOCK','SELF_APPROVAL'
  ]);
  assert.equal(result.findings[0].evidence.difference,'20.000000');
  assert.equal(result.findings[4].evidence.baseAmount,'500.000000');
  assert.equal(result.findings[6].evidence.onHand,'-3.000000');
});

test('finance fixture: bank, duplicate-payment, FX and local-time warnings are exact', () => {
  const result=engine.runFinanceChecks(fixture('seeded-payment-bank-fx'),period);
  assert.deepEqual(result.findings.map(x=>x.id),['BANK_UNMATCHED','DUPLICATE_PAYMENT','OFF_HOURS_POSTINGS','FX_JUMP']);
  assert.equal(result.findings[0].references[0].type,'bank_transaction');
  assert.equal(result.findings[2].evidence.timeZone,'Africa/Lagos');
});

test('finance fixture: tax and AR seeded discrepancy are explicitly skipped, never guessed', () => {
  const result=engine.runFinanceChecks(fixture('schema-gaps'),period);
  assert.deepEqual(result.findings,[]);
  assert.ok(result.coverage.checksSkipped.some(x=>x.id==='TAX_MISMATCH'&&/tax code\/rate/.test(x.reason)));
  assert.ok(result.coverage.checksSkipped.some(x=>x.id==='AR_CONTROL_MISMATCH'&&/mapping/.test(x.reason)));
});

test('finance arithmetic uses decimal micros and does not depend on journal line order', () => {
  const data=fixture('seeded-core-errors');
  const a=engine.runFinanceChecks(data,period);
  const shuffled=structuredClone(data); shuffled.journalEntries[0].lines.reverse();
  const b=engine.runFinanceChecks(shuffled,period);
  assert.deepEqual(a.findings,b.findings);
  const tb=engine.trialBalance(fixture('clean'),new Date('2026-01-31T23:59:59.000Z'));
  assert.equal(tb.totalDebits,'1000.000000'); assert.equal(tb.totalCredits,'1000.000000');
});

test('finance statements include current-period profit in the balance sheet equation', () => {
  const data=fixture('clean');
  data.accounts.push({id:'sales',code:'4000',name:'Sales',type:'REVENUE'});
  data.journalEntries.push({id:'j-sale',journalNumber:'JRN-SALE',status:'POSTED',transactionDate:'2026-01-10T12:00:00.000Z',lines:[{accountId:'cash',baseDebit:'100',baseCredit:'0'},{accountId:'sales',baseDebit:'0',baseCredit:'100'}]});
  const bs=engine.statements(data,new Date('2026-01-31T23:59:59.000Z'));
  assert.equal(bs.currentPeriodProfit,'100.000000');
  assert.equal(bs.difference,'0.000000');
});

test('variance drivers are ranked by absolute amount with deterministic ties', () => {
  const result=engine.comparePeriodDrivers([{key:'a',label:'A',amount:'100'},{key:'b',label:'B',amount:'50'}],[{key:'a',label:'A',amount:'180'},{key:'b',label:'B',amount:'20'},{key:'c',label:'C',amount:'40'}]);
  assert.equal(result.totalChange,'90.000000');
  assert.deepEqual(result.drivers.map(x=>[x.key,x.change]),[['a','80.000000'],['c','40.000000'],['b','-30.000000']]);
});

test('finance tools are exposed only to OWNER, ADMIN and ACCOUNTANT and accept no tenant id', () => {
  const registry=loadTs('src/assistant/tools/registry.ts',{
    '@nestjs/common':nestCommon,
    '@prisma/client':{Prisma:{Decimal:class Decimal{}}},
  });
  const names=['run_finance_checks','get_trial_balance','get_balance_sheet','get_income_statement','compare_periods','trace_account_balance','trace_journal_entry','list_reconciliation_gaps'];
  for(const role of ['OWNER','ADMIN','ACCOUNTANT']) for(const name of names) assert.ok(registry.toolsFor(role).some(t=>t.name===name),`${role}:${name}`);
  for(const role of ['MANAGER','STAFF']) for(const name of names) assert.ok(!registry.toolsFor(role).some(t=>t.name===name),`${role}:${name}`);
  for(const t of registry.toolRegistryForTests()) assert.ok(!Object.hasOwn(t.input_schema.properties||{},'tenantId'),t.name);
  const staff={tenantId:'tenant-A',userId:'u1',role:'STAFF',db:async fn=>fn({}),helpSearch:()=>[]};
  for(const name of names) assert.rejects(()=>registry.executeTool(staff,name,{}),/cannot use/);
});

test('finance repository tenant-A queries cannot return tenant-B ledger rows', async () => {
  const repo=loadTs('src/assistant/finance/repository.ts',{'@nestjs/common':nestCommon});
  const rows=[{id:'account-A',tenantId:'tenant-A'},{id:'account-B',tenantId:'tenant-B'}];
  const calls=[];
  const tx={};
  for(const model of ['account','journalEntry','invoice','invoiceItem','supplierInvoice','supplierPayment','stockMovement','bankTransaction','bankAccount','exchangeRate','taxConfiguration','approvalRequest','currency']) tx[model]={findMany:async args=>{calls.push([model,args]);if(model==='account')return rows.filter(r=>r.tenantId===args.where.tenantId);return []}};
  tx.tenant={findUnique:async args=>({id:args.where.id,baseCurrencyCode:'NGN'})};
  const data=await repo.loadFinanceDataset(tx,'tenant-A',new Date('2025-01-01'),new Date('2026-01-01'));
  assert.deepEqual(data.accounts.map(x=>x.id),['account-A']);
  for(const [model,args] of calls.filter(([model])=>model!=='currency')) assert.equal(args.where.tenantId,'tenant-A',model);
});

test('compare_periods tool returns correctly scaled base-currency changes and branch references', async () => {
  const registry=loadTs('src/assistant/tools/registry.ts',{
    '@nestjs/common':nestCommon,
    '@prisma/client':{Prisma:{Decimal:class Decimal{}}},
  });
  const invoices=[
    {id:'a1',tenantId:'tenant-A',branchId:'branch-A',customerId:'c1',invoiceNumber:'A-1',status:'PAID',issueDate:new Date('2026-01-05'),baseTotal:'100.000000',customer:{name:'Customer'},branch:{name:'Branch A'}},
    {id:'b1',tenantId:'tenant-A',branchId:'branch-B',customerId:'c2',invoiceNumber:'B-1',status:'PAID',issueDate:new Date('2026-01-06'),baseTotal:'50.000000',customer:{name:'Customer B'},branch:{name:'Branch B'}},
    {id:'a2',tenantId:'tenant-A',branchId:'branch-A',customerId:'c1',invoiceNumber:'A-2',status:'PAID',issueDate:new Date('2026-02-05'),baseTotal:'150.000000',customer:{name:'Customer'},branch:{name:'Branch A'}},
    {id:'b2',tenantId:'tenant-A',branchId:'branch-B',customerId:'c2',invoiceNumber:'B-2',status:'PAID',issueDate:new Date('2026-02-06'),baseTotal:'50.000000',customer:{name:'Customer B'},branch:{name:'Branch B'}},
  ];
  const empty=async()=>[];
  const tx={tenant:{findUnique:async()=>({baseCurrencyCode:'NGN'})},account:{findMany:empty},journalEntry:{findMany:empty},invoice:{findMany:async args=>invoices.filter(i=>i.tenantId===args.where.tenantId&&i.issueDate>=args.where.issueDate.gte&&i.issueDate<=args.where.issueDate.lte)},invoiceItem:{findMany:empty},supplierInvoice:{findMany:empty},supplierPayment:{findMany:empty},stockMovement:{findMany:empty},bankTransaction:{findMany:empty},bankAccount:{findMany:empty},exchangeRate:{findMany:empty},taxConfiguration:{findMany:empty},approvalRequest:{findMany:empty},currency:{findMany:empty}};
  const ctx={tenantId:'tenant-A',userId:'acct-1',role:'ACCOUNTANT',db:async fn=>fn(tx),helpSearch:()=>[]};
  const result=await registry.executeTool(ctx,'compare_periods',{metric:'sales',dimension:'branch',periodA:{from:'2026-01-01',to:'2026-01-31'},periodB:{from:'2026-02-01',to:'2026-02-28'}});
  assert.equal(result.data.totalChange,'50.000000');
  assert.equal(result.data.drivers[0].change,'50.000000');
  assert.equal(result.data.drivers[0].label,'Branch A');
  assert.deepEqual(result.references,[{type:'branch',id:'branch-A',label:'Branch A'},{type:'branch',id:'branch-B',label:'Branch B'}]);
});

test('finance repository uses only caller-bound tenant transaction and contains no tenantId tool input', () => {
  const source=fs.readFileSync(path.join(root,'src/assistant/finance/repository.ts'),'utf8');
  assert.match(source,/export async function loadFinanceDataset\(tx: any, tenantId: string/);
  assert.match(source,/where:\s*\{\s*tenantId/);
  const registry=fs.readFileSync(path.join(root,'src/assistant/tools/registry.ts'),'utf8');
  assert.match(registry,/db:\s*<T>\(work: \(tx: any\) => Promise<T>\) => Promise<T>/);
});
