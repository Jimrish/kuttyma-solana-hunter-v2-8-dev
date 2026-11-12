import test from 'node:test';
import assert from 'node:assert/strict';

import {
  findTransactionIndexInBlock,
  buildCanonicalEventOrder,
  isCanonicalEventOrder,
  compareCanonicalEventOrder,
  assertUniqueCanonicalEventOrders
} from '../canonical-event-order.js';

test('finds signature position in finalized block', () => {
  const block = {
    transactions: [
      { transaction: { signatures: ['signature-A'] } },
      { transaction: { signatures: ['signature-B'] } }
    ]
  };

  assert.deepEqual(
    findTransactionIndexInBlock(block, 'signature-B'),
    {
      status: 'VERIFIED',
      transactionIndex: 1,
      signature: 'signature-B'
    }
  );
});

test('supports direct signature array format', () => {
  const block = {
    transactions: [
      { signatures: ['signature-A'] }
    ]
  };

  assert.equal(
    findTransactionIndexInBlock(block, 'signature-A').transactionIndex,
    0
  );
});

test('missing signature is unavailable', () => {
  const result = findTransactionIndexInBlock(
    { transactions: [] },
    'missing-signature'
  );

  assert.equal(result.status, 'UNAVAILABLE');
});

test('missing block transaction list is unavailable', () => {
  assert.equal(
    findTransactionIndexInBlock(null, 'signature-A').status,
    'UNAVAILABLE'
  );
});

test('duplicate signature in block is rejected', () => {
  const block = {
    transactions: [
      { transaction: { signatures: ['signature-A'] } },
      { transaction: { signatures: ['signature-A'] } }
    ]
  };

  assert.equal(
    findTransactionIndexInBlock(block, 'signature-A').status,
    'REJECTED'
  );
});

test('builds valid canonical event order', () => {
  const order = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 4,
    instructionIndex: 2,
    eventIndex: 0
  });

  assert.equal(isCanonicalEventOrder(order), true);
});

test('rejects missing or invalid ordering fields', () => {
  assert.throws(() => buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: -1,
    instructionIndex: 2
  }));

  assert.throws(() => buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 4
  }));
});

test('compares events by slot then transaction then instruction', () => {
  const a = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 8,
    instructionIndex: 0
  });

  const b = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 9,
    instructionIndex: 0
  });

  const c = buildCanonicalEventOrder({
    slot: 101,
    transactionIndex: 0,
    instructionIndex: 0
  });

  assert.equal(compareCanonicalEventOrder(a, b), -1);
  assert.equal(compareCanonicalEventOrder(b, c), -1);
  assert.equal(compareCanonicalEventOrder(c, a), 1);
});

test('compares instruction and event indexes within a transaction', () => {
  const a = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 4,
    instructionIndex: 1,
    eventIndex: 0
  });

  const b = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 4,
    instructionIndex: 2,
    eventIndex: 0
  });

  assert.equal(compareCanonicalEventOrder(a, b), -1);
});

test('rejects duplicate canonical event positions', () => {
  const order = buildCanonicalEventOrder({
    slot: 100,
    transactionIndex: 4,
    instructionIndex: 2
  });

  assert.throws(() => assertUniqueCanonicalEventOrders([
    { canonicalOrder: order },
    { canonicalOrder: { ...order } }
  ]));
});

test('rejects events without canonical ordering evidence', () => {
  assert.throws(() => assertUniqueCanonicalEventOrders([
    { timestamp: 123456 }
  ]));
});
