import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { paginateWalletHistory } from './history-pagination.js';

function signature(char) {
  return { signature: bs58.encode(Buffer.alloc(64, char.charCodeAt(0))), slot: 1, status: 'SUCCESS' };
}

// Short final page means the available signature list ended.
const pages = [
  Array.from({ length: 3 }, (_, i) => signature(String(i + 1))),
  [signature('a'), signature('b')]
];

let calls = 0;

const normal = await paginateWalletHistory(async () => pages[calls++], {
  pageSize: 3,
  maxPages: 5,
  maxSignatures: 15
});

assert.equal(normal.signatureCount, 5);
assert.equal(normal.pagesFetched, 2);
assert.equal(normal.completePagination, true);
assert.equal(normal.terminationReason, 'END_OF_AVAILABLE_SIGNATURES');
assert.equal(normal.historicalCoverageVerified, false);
console.log('PASS: Pagination reaches end of available signatures');

// A full page followed by the page cap must remain incomplete.
const capped = await paginateWalletHistory(
  async () => Array.from({ length: 2 }, (_, i) => signature(i ? 'c' : 'd')),
  { pageSize: 2, maxPages: 1, maxSignatures: 10 }
);

assert.equal(capped.completePagination, false);
assert.equal(capped.terminationReason, 'SAFETY_LIMIT_REACHED');
console.log('PASS: Page safety limit does not certify history');

// Repeated signature must stop pagination.
let repeatCall = 0;
const repeated = await paginateWalletHistory(async () => {
  repeatCall++;
  return [signature('e'), signature('f')];
}, { pageSize: 2, maxPages: 3, maxSignatures: 10 });

assert.equal(repeated.completePagination, false);
assert.equal(repeated.terminationReason, 'DUPLICATE_SIGNATURE');
console.log('PASS: Duplicate signatures rejected');

// RPC errors must not be treated as end-of-history.
const failed = await paginateWalletHistory(async () => {
  throw new Error('Synthetic RPC failure');
});

assert.equal(failed.completePagination, false);
assert.equal(failed.terminationReason, 'RPC_ERROR');
console.log('PASS: RPC errors leave history incomplete');

console.log('\nAll history pagination tests passed.');
