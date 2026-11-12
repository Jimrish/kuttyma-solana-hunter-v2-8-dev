import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveCanonicalEventOrder
} from '../canonical-event-order-resolver.js';

test('resolves canonical order from finalized block position', async () => {
  const result = await resolveCanonicalEventOrder({
    slot: 500,
    signature: 'signature-B',
    instructionIndex: 3,
    getBlock: async slot => {
      assert.equal(slot, 500);
      return {
        transactions: [
          { transaction: { signatures: ['signature-A'] } },
          { transaction: { signatures: ['signature-B'] } }
        ]
      };
    }
  });

  assert.equal(result.status, 'VERIFIED');
  assert.deepEqual(result.canonicalOrder, {
    slot: 500,
    transactionIndex: 1,
    instructionIndex: 3,
    eventIndex: 0
  });
});

test('does not guess when block retrieval fails', async () => {
  const result = await resolveCanonicalEventOrder({
    slot: 500,
    signature: 'signature-A',
    instructionIndex: 0,
    getBlock: async () => {
      throw new Error('RPC unavailable');
    }
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('does not guess when signature is absent from block', async () => {
  const result = await resolveCanonicalEventOrder({
    slot: 500,
    signature: 'signature-A',
    instructionIndex: 0,
    getBlock: async () => ({ transactions: [] })
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('rejects duplicate signature positions', async () => {
  const result = await resolveCanonicalEventOrder({
    slot: 500,
    signature: 'signature-A',
    instructionIndex: 0,
    getBlock: async () => ({
      transactions: [
        { transaction: { signatures: ['signature-A'] } },
        { transaction: { signatures: ['signature-A'] } }
      ]
    })
  });

  assert.equal(result.status, 'REJECTED');
});

test('does not resolve when instruction index is missing', async () => {
  let blockCalled = false;

  const result = await resolveCanonicalEventOrder({
    slot: 500,
    signature: 'signature-A',
    instructionIndex: null,
    getBlock: async () => {
      blockCalled = true;
      return { transactions: [] };
    }
  });

  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(blockCalled, false);
});

test('rejects invalid slot', async () => {
  const result = await resolveCanonicalEventOrder({
    slot: -1,
    signature: 'signature-A',
    instructionIndex: 0,
    getBlock: async () => ({ transactions: [] })
  });

  assert.equal(result.status, 'REJECTED');
});
