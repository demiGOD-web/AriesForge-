const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');
const { AssistantRateLimitGuard } = loadTs('src/assistant/assistant-rate-limit.guard.ts', {
  '@nestjs/common': nestCommon,
  '@nestjs/config': { ConfigService: class { get(k){ return k==='ASSISTANT_USER_RATE_PER_MIN' ? '12' : undefined; } } },
});
function ctx(user){ return { switchToHttp(){ return { getRequest(){ return { user }; } }; } }; }
test('assistant limiter applies per-user request ceiling',()=>{
  const guard=new AssistantRateLimitGuard({get:()=>12}); const c=ctx({tenantId:'t1',userId:'u1'});
  for(let i=0;i<12;i++) assert.equal(guard.canActivate(c),true);
  assert.throws(()=>guard.canActivate(c),/rate limit/);
});
test('assistant limiter applies a separate per-company ceiling across users',()=>{
  const guard=new AssistantRateLimitGuard({get:()=>120});
  for(let i=0;i<60;i++) assert.equal(guard.canActivate(ctx({tenantId:'t1',userId:'u'+i})),true);
  assert.throws(()=>guard.canActivate(ctx({tenantId:'t1',userId:'u-new'})),/rate limit/);
  assert.equal(guard.canActivate(ctx({tenantId:'t2',userId:'u-new'})),true);
});

test('tenant rate-limit rejection does not consume the next user allowance', () => {
  const guard = new AssistantRateLimitGuard({ get: () => 120 });
  for (let i = 0; i < 60; i++) assert.equal(guard.canActivate(ctx({ tenantId: 't3', userId: 'u' + i })), true);
  assert.throws(() => guard.canActivate(ctx({ tenantId: 't3', userId: 'u-new' })), /rate limit/);
  // The user bucket was not consumed by the rejected company-level request.
  assert.equal(guard.buckets.get('u:t3:u-new'), undefined);
});
