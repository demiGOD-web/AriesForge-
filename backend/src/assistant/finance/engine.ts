/** Deterministic finance-review functions. Amounts are converted to integer micros
 * (10^-6) before arithmetic; no binary floating-point money sums are used. */
const SCALE = 1_000_000n;
type Ref = { type: string; id: string; label: string };
type Finding = { id: string; severity: 'info'|'review'|'important'; title: string; evidence: Record<string, unknown>; references: Ref[]; why: string };
const units = (value: unknown): bigint => {
  const s = value == null ? '0' : String(value).trim();
  if (!/^-?\d+(?:\.\d{1,12})?$/.test(s)) throw new Error(`Invalid decimal value: ${s}`);
  const neg = s.startsWith('-'), raw = neg ? s.slice(1) : s, [whole, frac=''] = raw.split('.');
  const n = BigInt(whole) * SCALE + BigInt((frac + '000000').slice(0,6));
  return neg ? -n : n;
};
const money = (n: bigint) => `${n < 0n ? '-' : ''}${(n < 0n ? -n : n) / SCALE}.${String((n < 0n ? -n : n) % SCALE).padStart(6,'0')}`;
const ref = (type: string, id: string, label: string): Ref => ({ type, id, label: String(label || id).slice(0,120) });
const day = (v: unknown) => new Date(String(v)).toISOString().slice(0,10);
const inRange = (v: unknown, from: Date, to: Date) => { const d = new Date(String(v)); return d >= from && d <= to; };
const addFinding = (out: Finding[], id: string, severity: Finding['severity'], title: string, evidence: Record<string,unknown>, refs: Ref[], why: string) => out.push({ id, severity, title, evidence, references: refs.slice(0,20), why });

export type FinanceDataset = {
  baseCurrencyCode: string; accounts: any[]; journalEntries: any[]; invoices: any[]; invoiceItems: any[];
  supplierInvoices: any[]; supplierPayments: any[]; stockMovements: any[]; bankTransactions: any[];
  bankAccounts: any[]; exchangeRates: any[]; taxConfigurations: any[]; approvals: any[]; currencies: any[];
  closedPeriods?: any[];
};
export type ReviewPeriod = { from: Date; to: Date; asOf?: Date };

function accountBalanceRows(data: FinanceDataset, asOf: Date) {
  const balances = new Map<string,{account:any; debit:bigint; credit:bigint}>();
  for (const a of data.accounts) balances.set(a.id,{account:a,debit:0n,credit:0n});
  for (const j of data.journalEntries) if (j.status === 'POSTED' && new Date(j.transactionDate) <= asOf) for (const l of (j.lines || []) as any[]) {
    const b=balances.get(l.accountId); if (!b) continue; b.debit += units(l.baseDebit); b.credit += units(l.baseCredit);
  }
  return [...balances.values()].map(b=>({accountId:b.account.id,code:b.account.code,name:b.account.name,type:b.account.type,debit:money(b.debit),credit:money(b.credit),balance:money(b.debit-b.credit)}));
}
export function trialBalance(data: FinanceDataset, asOf: Date) {
  const allRows=accountBalanceRows(data,asOf);
  const debit=allRows.reduce((s,r)=>s+units(r.debit),0n), credit=allRows.reduce((s,r)=>s+units(r.credit),0n);
  return { asOf:asOf.toISOString(), currencyCode:data.baseCurrencyCode, rows:allRows.slice(0,100), accountsTotal:allRows.length, rowsTruncated:allRows.length>100, totalDebits:money(debit), totalCredits:money(credit), difference:money(debit-credit) };
}
export function statements(data: FinanceDataset, asOf: Date) {
  const tb=trialBalance(data,asOf); let assets=0n, liabilities=0n, equity=0n, revenue=0n, expenses=0n;
  for (const r of accountBalanceRows(data,asOf)) { const net=units(r.balance); if(r.type==='ASSET') assets+=net; else if(r.type==='LIABILITY') liabilities-=net; else if(r.type==='EQUITY') equity-=net; }
  // No fiscal-year calendar exists in the current schema. Use calendar-year-to-date
  // earnings and disclose that assumption rather than silently invent a fiscal year.
  const yearStart=new Date(Date.UTC(asOf.getUTCFullYear(),0,1));
  for (const j of data.journalEntries) if(j.status==='POSTED'&&inRange(j.transactionDate,yearStart,asOf)) for(const l of j.lines||[]){const a=data.accounts.find(x=>x.id===l.accountId);if(!a)continue;if(a.type==='REVENUE')revenue+=units(l.baseCredit)-units(l.baseDebit);else if(a.type==='EXPENSE')expenses+=units(l.baseDebit)-units(l.baseCredit);}
  const profit=revenue-expenses;
  return { asOf:asOf.toISOString(),currencyCode:data.baseCurrencyCode,assets:money(assets),liabilities:money(liabilities),equity:money(equity),currentPeriodProfit:money(profit),profitBasis:'Calendar-year-to-date; fiscal-year start is not configured in the current schema.',liabilitiesAndEquityIncludingProfit:money(liabilities+equity+profit),difference:money(assets-liabilities-equity-profit),trialBalance:tb };
}
export function incomeStatement(data: FinanceDataset, from: Date, to: Date) {
  const sums=new Map<string,{account:any; debit:bigint;credit:bigint}>();
  for(const a of data.accounts) if(['REVENUE','EXPENSE'].includes(a.type)) sums.set(a.id,{account:a,debit:0n,credit:0n});
  for(const j of data.journalEntries) if(j.status==='POSTED'&&inRange(j.transactionDate,from,to)) for(const l of j.lines||[]){const s=sums.get(l.accountId);if(s){s.debit+=units(l.baseDebit);s.credit+=units(l.baseCredit);}}
  const rows=[...sums.values()].map(s=>({accountId:s.account.id,code:s.account.code,name:s.account.name,type:s.account.type,amount:money(s.account.type==='REVENUE'?s.credit-s.debit:s.debit-s.credit)}));
  const revenue=rows.filter(r=>r.type==='REVENUE').reduce((s,r)=>s+units(r.amount),0n), expenses=rows.filter(r=>r.type==='EXPENSE').reduce((s,r)=>s+units(r.amount),0n);
  return {from:from.toISOString(),to:to.toISOString(),currencyCode:data.baseCurrencyCode,rows:rows.slice(0,100),accountsTotal:rows.length,rowsTruncated:rows.length>100,revenue:money(revenue),expenses:money(expenses),netProfit:money(revenue-expenses)};
}

export function runFinanceChecks(data: FinanceDataset, period: ReviewPeriod) {
  const findings:Finding[]=[]; const ran:string[]=[]; const skipped:{id:string;reason:string}[]=[];
  const add=(id:string,sev:Finding['severity'],title:string,e:Record<string,unknown>,r:Ref[],why:string)=>addFinding(findings,id,sev,title,e,r,why);
  const journals=data.journalEntries.filter(j=>j.status==='POSTED'&&inRange(j.transactionDate,period.from,period.to));
  ran.push('JE_UNBALANCED');
  for(const j of journals){let d=0n,c=0n;for(const l of j.lines||[]){d+=units(l.baseDebit);c+=units(l.baseCredit);}if(d!==c)add('JE_UNBALANCED','important','Posted journal entry is not balanced',{journalNumber:j.journalNumber,debits:money(d),credits:money(c),difference:money(d-c)},[ref('journal_entry',j.id,j.journalNumber)],'A posted journal should have equal base-currency debits and credits.');}
  const tb=trialBalance(data,period.to); ran.push('TB_NOT_ZERO');
  if(units(tb.difference)!==0n)add('TB_NOT_ZERO','important','Trial balance does not net to zero',{debits:tb.totalDebits,credits:tb.totalCredits,difference:tb.difference,currencyCode:tb.currencyCode},[],'A balanced double-entry ledger should have equal total debits and credits.');
  const yearStart=new Date(Date.UTC(period.to.getUTCFullYear(),0,1)); const priorPl=new Map<string,bigint>();
  for(const j of data.journalEntries)if(j.status==='POSTED'&&new Date(j.transactionDate)<yearStart)for(const l of j.lines||[]){const a=data.accounts.find(x=>x.id===l.accountId);if(a&&['REVENUE','EXPENSE'].includes(a.type)){const v=units(l.baseCredit)-units(l.baseDebit);priorPl.set(a.id,(priorPl.get(a.id)||0n)+v);}}
  const priorUnclosed=[...priorPl.values()].some(v=>v!==0n);
  if(priorUnclosed) skipped.push({id:'BS_EQUATION',reason:'Prior-year revenue/expense balances remain open in the ledger and the schema has no configured fiscal-year close/retained-earnings mapping; the balance-sheet equation is not calculated to avoid a false alarm.'});
  else { ran.push('BS_EQUATION'); const bs=statements(data,period.to); if(units(bs.difference)!==0n)add('BS_EQUATION','important','Balance sheet equation does not balance',{assets:bs.assets,liabilities:bs.liabilities,equity:bs.equity,currentPeriodProfit:bs.currentPeriodProfit,liabilitiesAndEquityIncludingProfit:bs.liabilitiesAndEquityIncludingProfit,difference:bs.difference,currencyCode:bs.currencyCode},[],'Assets should equal liabilities plus equity and current calendar-year earnings.'); }
  skipped.push({id:'JE_IN_CLOSED_PERIOD',reason:'The current schema has no closed-period/period-lock records to compare against.'});
  ran.push('JE_BACKDATED');
  for(const j of journals){const created=new Date(j.createdAt),dated=new Date(j.transactionDate),days=(created.getTime()-dated.getTime())/86400000;if(days>30)add('JE_BACKDATED','review','Journal entry was created long after its transaction date',{journalNumber:j.journalNumber,transactionDate:day(j.transactionDate),createdAt:j.createdAt,daysBetween:Math.floor(days)},[ref('journal_entry',j.id,j.journalNumber)],'Backdated entries can affect period reporting and should be checked against source evidence.');}
  skipped.push({id:'AR_CONTROL_MISMATCH',reason:'No explicit receivables-control-account mapping exists in the schema.'},{id:'AP_CONTROL_MISMATCH',reason:'No explicit payables-control-account mapping exists in the schema.'},{id:'INVENTORY_CONTROL_MISMATCH',reason:'Stock movements do not store a complete valuation/cost ledger mapping, so an inventory-control comparison would be unreliable.'});
  if(data.bankTransactions.length===0) skipped.push({id:'BANK_UNMATCHED',reason:'No bank transactions have been imported for the tenant.'});
  else { ran.push('BANK_UNMATCHED'); for(const b of data.bankTransactions.filter((x:any)=>x.status==='UNMATCHED'))add('BANK_UNMATCHED','review','Bank transaction has not been matched',{date:day(b.transactionDate),amount:String(b.amount),currencyCode:b.currencyCode,status:b.status},[ref('bank_transaction',b.id,b.description||'Bank transaction')],'Unmatched bank activity can indicate missing or incorrectly classified cash movements.'); const cashIds=new Set(data.bankAccounts.map((x:any)=>x.accountId).filter(Boolean)); for(const j of journals){if((j.lines||[]).some((l:any)=>cashIds.has(l.accountId))&&!data.bankTransactions.some((b:any)=>b.matchedJournalEntryId===j.id))add('BANK_UNMATCHED','review','Cash-account journal has no linked bank transaction',{journalNumber:j.journalNumber,transactionDate:day(j.transactionDate),description:j.description},[ref('journal_entry',j.id,j.journalNumber)],'Confirm that this cash movement appears on the imported bank statement.');} }
  ran.push('DUPLICATE_INVOICE');
  const inv=data.invoices.filter(i=>!['DRAFT','VOID'].includes(i.status)&&inRange(i.issueDate,period.from,period.to));
  const invoiceGroups=new Map<string,any[]>();for(const row of inv){const key=row.customerId+'|'+String(row.baseTotal);const list=invoiceGroups.get(key)||[];list.push(row);invoiceGroups.set(key,list);}for(const list of invoiceGroups.values()){list.sort((a,b)=>new Date(a.issueDate).getTime()-new Date(b.issueDate).getTime());for(let i=1;i<list.length;i++){const a=list[i-1],b=list[i],daysApart=Math.floor(Math.abs(new Date(a.issueDate).getTime()-new Date(b.issueDate).getTime())/86400000);if(daysApart<=3)add('DUPLICATE_INVOICE','important','Invoices have the same customer, base amount and nearby issue dates',{invoiceNumbers:[a.invoiceNumber,b.invoiceNumber],baseAmount:money(units(a.baseTotal)),currencyCode:a.baseCurrencyCode,daysApart},[ref('invoice',a.id,a.invoiceNumber),ref('invoice',b.id,b.invoiceNumber)],'This pattern may represent a duplicate billing document; compare the underlying sale and customer order.');}}
  ran.push('DUPLICATE_PAYMENT');
  const pays=data.supplierPayments.filter(p=>inRange(p.paymentDate,period.from,period.to));
  const paymentGroups=new Map<string,any[]>();for(const row of pays){const key=row.supplierId+'|'+String(row.baseAmount);const list=paymentGroups.get(key)||[];list.push(row);paymentGroups.set(key,list);}for(const list of paymentGroups.values()){list.sort((a,b)=>new Date(a.paymentDate).getTime()-new Date(b.paymentDate).getTime());for(let i=1;i<list.length;i++){const a=list[i-1],b=list[i],daysApart=Math.floor(Math.abs(new Date(a.paymentDate).getTime()-new Date(b.paymentDate).getTime())/86400000);if(daysApart<=3)add('DUPLICATE_PAYMENT','important','Supplier payments have the same supplier, base amount and nearby dates',{paymentReferences:[a.paymentReference,b.paymentReference],baseAmount:money(units(a.baseAmount)),currencyCode:data.baseCurrencyCode,daysApart},[ref('supplier_payment',a.id,a.paymentReference),ref('supplier_payment',b.id,b.paymentReference)],'Confirm that these are separate payments and not a duplicate disbursement.');}}
  ran.push('INVOICE_NUMBER_GAP');
  const seq=new Map<string,any[]>();for(const i of inv){const m=/^(.*?)(\d+)$/.exec(i.invoiceNumber);if(m){const a=seq.get(m[1])||[];a.push({n:Number(m[2]),row:i});seq.set(m[1],a);}}
  for(const [prefix,items] of seq){const sorted=items.sort((a,b)=>a.n-b.n);for(let x=1;x<sorted.length;x++)if(sorted[x].n-sorted[x-1].n>1)add('INVOICE_NUMBER_GAP','review','Invoice numbering sequence contains a gap',{prefix,previous:sorted[x-1].row.invoiceNumber,next:sorted[x].row.invoiceNumber,missingCount:sorted[x].n-sorted[x-1].n-1},[ref('invoice',sorted[x-1].row.id,sorted[x-1].row.invoiceNumber),ref('invoice',sorted[x].row.id,sorted[x].row.invoiceNumber)],'A gap can be legitimate (for example, a voided or reserved number); reconcile it to the invoice register.');}
  skipped.push({id:'TAX_MISMATCH',reason:'Invoice records do not retain the tax code/rate applied to each document; current country tax settings alone cannot prove the original calculation.'});
  ran.push('NEGATIVE_STOCK');
  const stock=new Map<string,{qty:bigint; rows:any[]}>();for(const m of data.stockMovements){const k=m.warehouseId+'|'+m.productId;const s=stock.get(k)||{qty:0n,rows:[]};const q=units(m.quantity);s.qty+=['ISSUE','TRANSFER_OUT'].includes(m.movementType)?-q:q;s.rows.push(m);stock.set(k,s);}
  for(const [key,s] of stock)if(s.qty<0n){const [warehouseId,productId]=key;const latest=s.rows.sort((a,b)=>new Date(b.occurredAt).getTime()-new Date(a.occurredAt).getTime())[0];add('NEGATIVE_STOCK','important','Stock position is negative',{onHand:money(s.qty),warehouseId,productId},[ref('product',productId,latest.product?.name||productId),ref('warehouse',warehouseId,latest.warehouse?.name||warehouseId)],'Negative on-hand quantity can indicate missing receipts, incorrect transfers or posting-order problems.');}
  skipped.push({id:'MARGIN_OUTLIER',reason:'Product costPrice has no currency or effective-date field, so it cannot safely be compared with invoice-line prices across a multi-currency tenant.'},{id:'ROUND_NUMBER_ENTRIES',reason:'Journal entries do not identify manual versus automated origin; classifying every round-number entry as manual would create false positives.'});
  ran.push('OFF_HOURS_POSTINGS');
  for(const j of journals){const posted=j.postedAt?new Date(j.postedAt):null;if(posted){let hour=posted.getUTCHours();let zone=j.branch?.timeZone||'UTC';try{hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'2-digit',hourCycle:'h23'}).formatToParts(posted).find(p=>p.type==='hour')?.value||hour);}catch(_){zone='UTC';}if(hour<5||hour>=23)add('OFF_HOURS_POSTINGS','review','Journal entry was posted at an unusual branch-local hour',{journalNumber:j.journalNumber,postedAt:posted.toISOString(),localHour:hour,timeZone:zone},[ref('journal_entry',j.id,j.journalNumber)],'Confirm the posting was expected for this branch and time zone.');}}
  ran.push('SELF_APPROVAL');
  for(const a of data.approvals)if(a.status==='APPROVED'&&a.requestedBy&&a.decisionBy===a.requestedBy)add('SELF_APPROVAL','review','Approval was completed by the requester',{entityType:a.entityType,entityId:a.entityId,decisionAt:a.decisionAt},[ref(a.entityType.toLowerCase(),a.entityId,a.entityType+' '+a.entityId),ref('approval_request',a.id,'Approval '+a.id)],'The same account requested and approved this item; check whether the workflow permits self-approval.');
  ran.push('FX_JUMP');
  const fxGroups=new Map<string,any[]>();for(const r of data.exchangeRates){const k=r.fromCurrencyCode+'/'+r.toCurrencyCode;const a=fxGroups.get(k)||[];a.push(r);fxGroups.set(k,a);}for(const [pair,rows] of fxGroups){rows.sort((a,b)=>new Date(a.effectiveAt).getTime()-new Date(b.effectiveAt).getTime());for(let i=1;i<rows.length;i++){const prev=units(rows[i-1].rate),cur=units(rows[i].rate);if(new Date(rows[i].effectiveAt)>=period.from&&new Date(rows[i].effectiveAt)<=period.to&&prev>0n&&(cur>prev*150n/100n||cur<prev*50n/100n))add('FX_JUMP','review','Exchange rate changed by more than 50% between consecutive records',{pair,previousRate:money(prev),rate:money(cur),previousDate:day(rows[i-1].effectiveAt),effectiveAt:day(rows[i].effectiveAt)},[], 'Confirm the source, direction and effective date of the exchange-rate update.');}}
  const checksRun=[...new Set(ran)], checksTotal=19, findingsTotal=findings.length, visibleFindings=findings.slice(0,20);
  return {period:{from:period.from.toISOString(),to:period.to.toISOString()},baseCurrencyCode:data.baseCurrencyCode,coverage:{checksTotal,checksRun,checksSkipped:skipped,ranCount:checksRun.length,skippedCount:skipped.length,note:`Ran ${checksRun.length} of ${checksTotal} checks; ${skipped.map(x=>x.id).join(', ')||'none'} skipped. This is a review aid, not an audit.`},findings:visibleFindings,findingsTotal,findingsTruncated:findingsTotal>visibleFindings.length};
}

export function comparePeriodDrivers(a: Array<{key:string;label:string;amount:unknown}>, b: Array<{key:string;label:string;amount:unknown}>) {
  const before=new Map(a.map(x=>[x.key,x])), after=new Map(b.map(x=>[x.key,x]));
  const keys=[...new Set([...before.keys(),...after.keys()])]; const rows=keys.map(key=>{const x=before.get(key),y=after.get(key),old=units(x?.amount),next=units(y?.amount),change=next-old;return {key,label:y?.label||x?.label||key,periodA:money(old),periodB:money(next),change:money(change),changeUnits:change};});
  const total=rows.reduce((s,r)=>s+r.changeUnits,0n);rows.sort((x,y)=>{const ax=x.changeUnits<0n?-x.changeUnits:x.changeUnits,ay=y.changeUnits<0n?-y.changeUnits:y.changeUnits;return ax===ay?x.key.localeCompare(y.key):ax>ay?-1:1;});
  return {totalChange:money(total),drivers:rows.slice(0,20).map(r=>({key:r.key,label:r.label,periodA:r.periodA,periodB:r.periodB,change:r.change,contributionPercent:total===0n?'0.00':(Number(r.changeUnits*10000n/total)/100).toFixed(2)}))};
}
