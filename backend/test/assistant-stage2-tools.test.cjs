const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');
class Decimal {
  constructor(v=0){this.v=Number(v)} add(x){return new Decimal(this.v+Number(x?.v??x))} sub(x){return new Decimal(this.v-Number(x?.v??x))} mul(x){return new Decimal(this.v*Number(x?.v??x))} negated(){return new Decimal(-this.v)} lte(x){return this.v<=Number(x?.v??x)} isZero(){return this.v===0} comparedTo(x){return this.v-Number(x?.v??x)} toString(){return String(this.v)}
}
const { toolsFor, execute, executeTool, toolRegistryForTests } = loadTs('src/assistant/tools/registry.ts', {
  '@nestjs/common': nestCommon,
  '@prisma/client': { Prisma: { Decimal } },
});

test('Stage 2 registry exposes only role-appropriate business tools', () => {
  const staff = toolsFor('STAFF').map(x=>x.name);
  assert.deepEqual(staff.sort(), ['get_low_stock','get_stock_item','search_help'].sort());
  const accountant = toolsFor('ACCOUNTANT').map(x=>x.name);
  for (const name of ['get_sales_summary','list_invoices','get_low_stock','get_stock_item','list_suppliers_due']) assert.ok(accountant.includes(name), name);
  assert.ok(!toolsFor('MANAGER').some(x=>x.name==='list_suppliers_due'));
  assert.ok(!toolsFor('STAFF').some(x=>/finance|trial_balance|journal|reconcil/i.test(x.name)));
});

test('No Stage 2 tool schema accepts a tenant id', () => {
  for (const tool of toolRegistryForTests()) {
    assert.equal(tool.input_schema.additionalProperties, false, tool.name);
    assert.ok(!Object.hasOwn(tool.input_schema.properties || {}, 'tenantId'), tool.name);
  }
});

test('STAFF cannot execute finance-sensitive sales or supplier tools, even if requested by model', async () => {
  const ctx = { tenantId:'tenant-A', userId:'staff-1', role:'STAFF', db: async fn=>fn({}), helpSearch:()=>[] };
  await assert.rejects(()=>executeTool(ctx,'get_sales_summary',{from:'2026-01-01',to:'2026-01-31'}), /cannot use/);
  await assert.rejects(()=>executeTool(ctx,'list_suppliers_due',{}), /cannot use/);
  await assert.rejects(()=>execute('OWNER','get_low_stock',{},ctx), /does not match/);
});

test('A tenant-A principal scopes the stock query through its bound tenant transaction', async () => {
  const trustedTenantId = 'tenant-A';
  let tenantScope = null;
  const ctx = {
    tenantId:trustedTenantId, userId:'user-A', role:'STAFF', helpSearch:()=>[],
    db: async work => { tenantScope = trustedTenantId; return work({ product: { findFirst: async query => {
      assert.deepEqual(query, { where:{tenantId:'tenant-A',id:'product-A'}, select:{id:true,sku:true,name:true} });
      return tenantScope === 'tenant-A' ? {id:'product-A',sku:'A-1',name:'Tenant A product'} : null;
    }}, stockMovement:{groupBy:async()=>[],findMany:async()=>[]},warehouse:{findMany:async()=>[]} }); }
  };
  const result = await executeTool(ctx,'get_stock_item',{productId:'product-A'});
  assert.equal(tenantScope,'tenant-A');
  assert.equal(result.data.product.name,'Tenant A product');
  assert.equal(result.references[0].id,'product-A');
});

test('Tool input validation rejects tenant spoofing and malformed date ranges', async () => {
  const ctx = { tenantId:'tenant-A', userId:'u', role:'OWNER', db:async fn=>fn({}), helpSearch:()=>[] };
  await assert.rejects(()=>executeTool(ctx,'get_stock_item',{productId:'p',tenantId:'tenant-B'}), /Unexpected tool input field/);
  await assert.rejects(()=>executeTool(ctx,'get_sales_summary',{from:'2026-02-01',to:'2026-01-01'}), /before to/);
  await assert.rejects(()=>executeTool(ctx,'list_invoices',{status:'NOT_A_STATUS'}), /Invalid status/);
  await assert.rejects(()=>executeTool(ctx,'get_sales_summary',{from:'2026-02-31',to:'2026-03-31'}), /Invalid from/);
});

test('Assistant chat executor always binds database work to the verified principal tenant', () => {
  const fs=require('node:fs');
  const src=fs.readFileSync(require('node:path').join(__dirname,'../src/assistant/assistant.service.ts'),'utf8');
  assert.match(src,/tenantId: principal\.tenantId/);
  assert.match(src,/this\.db\.run\(principal\.tenantId, work\)/);
  assert.doesNotMatch(src,/call\.input\.tenantId|dto\.tenantId|input\.tenantId/);
});

test('sales summary uses exact aggregate totals and returns invoice references', async () => {
  const seen = [];
  const ctx = { tenantId:'tenant-A',userId:'u',role:'ACCOUNTANT',helpSearch:()=>[],db:async work=>work({
    invoice:{aggregate:async q=>{seen.push(q.where);return {_count:{_all:2},_sum:{baseTotal:new Decimal(125)}};},findMany:async q=>[{id:'i1',invoiceNumber:'INV-1',issueDate:new Date('2026-01-03T00:00:00Z'),baseTotal:new Decimal(125),baseCurrencyCode:'NGN',branch:{name:'Lagos'}}]},tenant:{findUnique:async()=>({baseCurrencyCode:'NGN'})},
  })};
  const r=await executeTool(ctx,'get_sales_summary',{from:'2026-01-01',to:'2026-01-31',groupBy:'month'});
  assert.equal(seen[0].tenantId,'tenant-A');
  assert.equal(r.data.invoiceCount,2);
  assert.equal(r.data.totalBase,'125');
  assert.equal(r.references[0].id,'i1');
});

test('invoice search is bounded, tenant-scoped and omits customer contact details', async () => {
  const ctx={tenantId:'tenant-A',userId:'u',role:'MANAGER',helpSearch:()=>[],db:async work=>work({invoice:{findMany:async q=>{
    assert.equal(q.where.tenantId,'tenant-A'); assert.equal(q.take,26);
    return [{id:'i1',invoiceNumber:'INV-1',status:'SENT',issueDate:new Date('2026-01-01'),dueDate:null,total:new Decimal(50),currencyCode:'NGN',baseTotal:new Decimal(50),baseCurrencyCode:'NGN',customer:{id:'c1',name:'Customer'},branch:{id:'b1',name:'Lagos'}}];
  }}})};
  const r=await executeTool(ctx,'list_invoices',{});
  assert.equal(r.data[0].customer,'Customer');
  assert.equal(Object.hasOwn(r.data[0],'email'),false);
  assert.equal(r.references[0].type,'invoice');
});

test('low-stock aggregation uses grouped movement totals rather than partial movement history', async () => {
  const ctx={tenantId:'tenant-A',userId:'u',role:'STAFF',helpSearch:()=>[],db:async work=>work({
    stockMovement:{groupBy:async q=>{assert.equal(q.where.tenantId,'tenant-A');return [
      {warehouseId:'w1',productId:'p1',movementType:'OPENING',_sum:{quantity:new Decimal(5)}},
      {warehouseId:'w1',productId:'p1',movementType:'ISSUE',_sum:{quantity:new Decimal(5)}},
    ];}},
    product:{findMany:async()=>[{id:'p1',sku:'SKU-1',name:'Flour'}]},
    warehouse:{findMany:async()=>[{id:'w1',name:'Main'}]},
  })};
  const r=await executeTool(ctx,'get_low_stock',{});
  assert.equal(r.data[0].onHand,'0');
  assert.equal(r.references[0].id,'p1');
});

test('stock item on-hand is calculated from all movement groups and recent movements are separately limited', async () => {
  const ctx={tenantId:'tenant-A',userId:'u',role:'STAFF',helpSearch:()=>[],db:async work=>work({
    product:{findFirst:async q=>{assert.equal(q.where.tenantId,'tenant-A');return {id:'p1',sku:'SKU-1',name:'Flour'};}},
    stockMovement:{groupBy:async()=>[
      {warehouseId:'w1',movementType:'OPENING',_sum:{quantity:new Decimal(10)}},
      {warehouseId:'w1',movementType:'ISSUE',_sum:{quantity:new Decimal(3)}},
    ],findMany:async()=>[{id:'m1',movementType:'ISSUE',quantity:new Decimal(3),occurredAt:new Date('2026-01-01'),warehouse:{id:'w1',name:'Main'}}]},
    warehouse:{findMany:async()=>[{id:'w1',name:'Main'}]},
  })};
  const r=await executeTool(ctx,'get_stock_item',{productId:'p1'});
  assert.equal(r.data.stock[0].onHand,'7');
  assert.equal(r.data.recentMovements[0].type,'ISSUE');
  assert.equal(Object.hasOwn(r.data.recentMovements[0],'reference'),false);
});

test('supplier due balances use the actual base-currency amounts of recorded payments', async () => {
  const ctx={tenantId:'tenant-A',userId:'u',role:'ACCOUNTANT',helpSearch:()=>[],db:async work=>work({supplierInvoice:{findMany:async q=>{
    assert.equal(q.where.tenantId,'tenant-A'); assert.deepEqual(q.where.status.in,['APPROVED','PARTIALLY_PAID']);
    return [{id:'si1',invoiceNumber:'SUP-1',dueDate:new Date('2026-01-10'),total:new Decimal(100),amountPaid:new Decimal(20),baseTotal:new Decimal(150),status:'APPROVED',currencyCode:'USD',baseCurrencyCode:'NGN',supplier:{id:'s1',name:'Supplier'}}];
  }},supplierPayment:{groupBy:async q=>{assert.equal(q.where.tenantId,'tenant-A');return [{supplierInvoiceId:'si1',_sum:{baseAmount:new Decimal(30)}}];}}})};
  const r=await executeTool(ctx,'list_suppliers_due',{withinDays:30});
  assert.equal(r.data[0].outstanding,'80');
  assert.equal(r.data[0].baseOutstanding,'120');
  assert.equal(r.references[0].type,'supplier_invoice');
});

test('branch overview returns only aggregate workforce counts and tenant-scoped branch references', async () => {
  const ctx={tenantId:'tenant-A',userId:'u',role:'MANAGER',helpSearch:()=>[],db:async work=>work({branch:{findMany:async q=>{
    assert.equal(q.where.tenantId,'tenant-A');
    return [{id:'b1',name:'Lagos',code:'LOS',countryCode:'NG',operatingCurrencyCode:'NGN',isActive:true,warehouses:[{id:'w1',name:'Main',isActive:true}],_count:{invoices:8,employees:4}}];
  }}})};
  const r=await executeTool(ctx,'get_branch_overview',{});
  assert.equal(r.data[0].employeeCount,4);
  assert.equal(Object.hasOwn(r.data[0],'salary'),false);
  assert.equal(r.references[0].id,'b1');
});

test('tenant A cannot retrieve a product belonging to tenant B', async () => {
  const ctx={tenantId:'tenant-A',userId:'user-A',role:'STAFF',helpSearch:()=>[],db:async work=>work({
    product:{findFirst:async q=>{assert.equal(q.where.tenantId,'tenant-A');return q.where.id==='product-B'?null:{id:'product-A',sku:'A-1',name:'A product'};}},
    stockMovement:{groupBy:async()=>[],findMany:async()=>[]},warehouse:{findMany:async()=>[]},
  })};
  const result=await executeTool(ctx,'get_stock_item',{productId:'product-B'});
  assert.deepEqual(result.data,{found:false});
  assert.deepEqual(result.references,[]);
});

test('assistant registry is read-only, tenant guarded, and isolated from platform assistant code', () => {
  const fs=require('node:fs'),path=require('node:path');
  const srcRoot=path.join(__dirname,'../src');
  const registry=fs.readFileSync(path.join(srcRoot,'assistant/tools/registry.ts'),'utf8');
  const module=fs.readFileSync(path.join(srcRoot,'assistant/assistant.module.ts'),'utf8');
  const controller=fs.readFileSync(path.join(srcRoot,'assistant/assistant.controller.ts'),'utf8');
  const platformFiles=fs.readdirSync(path.join(srcRoot,'platform'),{recursive:true}).filter(x=>String(x).endsWith('.ts'));
  assert.doesNotMatch(module,/src\/platform|PlatformPrismaService/);
  assert.ok(platformFiles.every(f=>!fs.readFileSync(path.join(srcRoot,'platform',f),'utf8').includes("from '../assistant")));
  assert.match(controller,/JwtAuthGuard,\s*TenantGuard,\s*RolesGuard/);
  assert.match(controller,/AssistantRateLimitGuard/);
  assert.match(registry,/tenantId:ctx\.tenantId/);
  for(const tool of toolRegistryForTests()) {
    assert.match(tool.name,/^(list_|get_|search_|run_|trace_|compare_|propose_correcting_entry$)/);
    if (tool.name !== 'propose_correcting_entry') assert.ok(!/create|update|delete|approve|reject|send|pay|post/i.test(tool.name));
  }
});

test('company A JWT cannot retrieve company B stock records even when it knows the B product id', async () => {
  const records = [
    { tenantId: 'tenant-A', id: 'product-A', sku: 'A-1', name: 'A item' },
    { tenantId: 'tenant-B', id: 'product-B', sku: 'B-1', name: 'B item' },
  ];
  const makeContext = tenantId => ({
    tenantId, userId: tenantId + '-user', role: 'STAFF', helpSearch: () => [],
    db: async work => work({
      product: { findFirst: async query => records.find(row => row.tenantId === tenantId && row.id === query.where.id) || null },
      stockMovement: { groupBy: async () => [], findMany: async () => [] },
      warehouse: { findMany: async () => [] },
    }),
  });
  const a = await executeTool(makeContext('tenant-A'), 'get_stock_item', { productId: 'product-B' });
  const b = await executeTool(makeContext('tenant-B'), 'get_stock_item', { productId: 'product-B' });
  assert.deepEqual(a.data, { found: false });
  assert.equal(b.data.product.name, 'B item');
  assert.equal(a.references.length, 0);
});

test('Stage 2 validators reject impossible calendar dates and invalid invoice status values', async () => {
  const ctx = { tenantId: 'tenant-A', userId: 'u', role: 'ACCOUNTANT', db: async work => work({}), helpSearch: () => [] };
  await assert.rejects(() => executeTool(ctx, 'get_sales_summary', { from: '2026-02-31', to: '2026-03-31' }), /Invalid from/);
  await assert.rejects(() => executeTool(ctx, 'list_invoices', { status: 'HACKED' }), /Invalid status/);
});
