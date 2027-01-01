const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');

const UserRole = { OWNER: 'OWNER', ADMIN: 'ADMIN', MANAGER: 'MANAGER', STAFF: 'STAFF' };
const { UsersService } = loadTs('src/users/users.service.ts', {
  '@nestjs/common': nestCommon, '@prisma/client': { UserRole }, bcrypt: {},
  '../database/tenant-prisma.service': {}, '../common/security/password': { BCRYPT_COST: 12 },
  '../common/license/license': { isWithinLimit: (n, max) => max == null || n < max },
});

function setup(target, { active = 1, max = 5 } = {}) {
  const writes = [];
  const tx = {
    tenant: { findUnique: async () => ({ maxUsers: max }) },
    tenantMembership: {
      findUnique: async () => target,
      count: async () => active,
      update: async ({ data }) => { writes.push(data); return { ...target, ...data }; },
    },
  };
  return { writes, svc: new UsersService({ runAudited: (_t, _a, fn) => fn(tx) }) };
}
const off = (role) => ({ userId: 'u2', role, isActive: false });

test('reactivate: restores an inactive member', async () => {
  const { svc, writes } = setup(off('STAFF'));
  await svc.reactivate('t', 'u2', 'u1', 'ADMIN');
  assert.deepEqual(writes, [{ isActive: true }]);
});

for (const [name, target, actor, opts, error] of [
  ['unknown member', null, 'OWNER', {}, /not found/],
  ['owner row', off('OWNER'), 'OWNER', {}, /owner membership/],
  ['admin restoring an admin', off('ADMIN'), 'ADMIN', {}, /Only the owner/],
  ['already active', { ...off('STAFF'), isActive: true }, 'OWNER', {}, /already active/],
  ['plan limit reached', off('STAFF'), 'OWNER', { active: 5 }, /user limit/],
]) {
  test(`reactivate refuses: ${name}`, async () => {
    const { svc, writes } = setup(target, opts);
    await assert.rejects(svc.reactivate('t', 'u2', 'u1', actor), error);
    assert.equal(writes.length, 0);
  });
}
