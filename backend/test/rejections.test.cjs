// Rejection review rules, against in-memory stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');

const { RejectionsService } = loadTs('src/rejections/rejections.service.ts', {
  '@nestjs/common': nestCommon, '@prisma/client': { Prisma: {} }, '../database/tenant-prisma.service': {}, '../numbering/document-number.service': {},
  '../inventory/stock-ledger.service': {}, '../sales/sales-context': { assignedPlaces: async () => null },
});

function setup(claimed = 1) {
  const moves = [];
  const tx = { rejection: { findFirst: async () => ({ id: 'r1', no: 'REJ-00001', warehouseId: 'w1', productId: 'p1', quantity: 2, reason: 'Burnt', raisedBy: 'staff' }), updateMany: async () => ({ count: claimed }) } };
  const service = new RejectionsService({ runAudited: (_t, _u, fn) => fn(tx) }, {}, { postMany: async (_tx, _t, _u, m) => moves.push(m) });
  return { service, moves };
}
const boss = { tenantId: 't1', userId: 'boss', role: 'MANAGER' };

test('approving issues the stock once, referenced to the document', async () => {
  const { service, moves } = setup();
  await service.decide(boss, 'r1', true);
  assert.equal(moves.length, 1); assert.equal(moves[0].movementType, 'ISSUE'); assert.equal(moves[0].reference, 'REJ-00001');
});
test('declining, a second review and reviewing your own move no stock', async () => {
  const a = setup(); await a.service.decide(boss, 'r1', false, 'Fine to sell'); assert.equal(a.moves.length, 0);
  const b = setup(0); await assert.rejects(b.service.decide(boss, 'r1', true), /already been reviewed/); assert.equal(b.moves.length, 0);
  await assert.rejects(setup().service.decide({ ...boss, userId: 'staff' }, 'r1', true), /Someone else/);
});
