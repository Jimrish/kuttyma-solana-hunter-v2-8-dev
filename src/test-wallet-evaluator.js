import assert from 'node:assert/strict';
import { evaluateWallet } from './wallet-evaluator.js';

const trades = Array.from({ length: 120 }, (_, i) => ({
  verified: true,
  costBasisComplete: true,
  pnlUsd: 1,
  feesUsd: 0.01,
  priceSource: 'SYNTHETIC_TEST_PRICE',
  closedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()
}));

const result = evaluateWallet({
  address: '11111111111111111111111111111111',
  historyVerified: true,
  closedTrades: trades
});

assert.equal(result.qualified, false);
assert.equal(result.historyVerified, false);
assert.equal(result.reason, 'History coverage audit is not yet available');

console.log('PASS: Caller cannot bypass history verification');
console.log('PASS: Wallet remains unqualified pending independent audit');
