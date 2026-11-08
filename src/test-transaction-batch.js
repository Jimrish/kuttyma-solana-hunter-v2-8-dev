import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { retrieveTransactionBatch } from './transaction-batch.js';

const sig = char => bs58.encode(Buffer.alloc(64, char.charCodeAt(0)));

// All transactions retrieved.
const successful = await retrieveTransactionBatch(
  [sig('a'), sig('b')],
  async signature => ({ signature, meta: { err: null } })
);

assert.equal(successful.retrieved, 2);
assert.equal(successful.retrievalComplete, true);
assert.equal(successful.historicalCoverageVerified, false);
assert.equal(successful.records[0].verifiedTrade, false);
console.log('PASS: Transactions retrieved without claiming verified swaps');

// Missing transaction.
const missing = await retrieveTransactionBatch(
  [sig('c')],
  async () => null
);

assert.equal(missing.missing, 1);
assert.equal(missing.retrievalComplete, false);
console.log('PASS: Missing transactions recorded');

// RPC error.
const failed = await retrieveTransactionBatch(
  [sig('d')],
  async () => {
    throw new Error('Synthetic RPC failure');
  }
);

assert.equal(failed.errors, 1);
assert.equal(failed.retrievalComplete, false);
console.log('PASS: RPC failures recorded');

// Duplicate signatures.
const duplicate = await retrieveTransactionBatch(
  [sig('e'), sig('e')],
  async signature => ({ signature })
);

assert.equal(duplicate.invalid, 1);
assert.equal(duplicate.retrievalComplete, false);
console.log('PASS: Duplicate signatures rejected');

// Transaction limit.
const capped = await retrieveTransactionBatch(
  Array.from({ length: 3 }, (_, i) => sig(String(i + 1))),
  async signature => ({ signature }),
  { maxTransactions: 2 }
);

assert.equal(capped.requested, 2);
assert.equal(capped.limitReached, true);
assert.equal(capped.retrievalComplete, false);
console.log('PASS: Transaction limit enforced');

console.log('\nAll transaction batch tests passed.');
