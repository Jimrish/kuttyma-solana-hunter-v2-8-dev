import assert from 'node:assert/strict';
import { reconstructFifoTrades } from './fifo-reconstructor.js';

const token = 'SyntheticTokenAddress';

function event(signature, side, quantity, priceUsd, feeUsd, minute) {
  return {
    signature,
    tokenAddress: token,
    side,
    quantity,
    priceUsd,
    feeUsd,
    timestamp: `2026-11-07T10:${String(minute).padStart(2, '0')}:00.000Z`,
    priceSource: 'SYNTHETIC_TEST_PRICE',
    verification: {
      transactionSucceeded: true,
      dexInstructionVerified: true,
      walletBalanceVerified: true
    }
  };
}

// Buy 10 at $2, sell 10 at $3.
// Buy fee $1, sell fee $1. Net profit = $8.
const full = reconstructFifoTrades([
  event('buy-1', 'BUY', 10, 2, 1, 1),
  event('sell-1', 'SELL', 10, 3, 1, 2)
], { historyComplete: true });

assert.equal(full.closedTrades, 1);
assert.equal(full.trades[0].pnlUsd, 8);
assert.equal(full.trades[0].feesUsd, 2);
assert.equal(full.historyVerified, false);
assert.equal(full.historyVerificationStatus, 'PENDING_COVERAGE_AUDIT');
console.log('PASS: Full buy and sell accounting; history awaits independent audit');

// Buy 10 at $2, sell 4 at $3.
// Remaining inventory = 6.
const partial = reconstructFifoTrades([
  event('buy-2', 'BUY', 10, 2, 0, 1),
  event('sell-2', 'SELL', 4, 3, 0, 2)
], { historyComplete: true });

assert.equal(partial.closedTrades, 1);
assert.equal(partial.trades[0].pnlUsd, 4);
assert.equal(partial.openPositions[0].quantity, 6);
console.log('PASS: Partial sale and remaining inventory');

// Buy 5 at $2, then 5 at $4; sell 6 at $5.
// FIFO cost = 5*2 + 1*4 = $14.
const multiple = reconstructFifoTrades([
  event('buy-3', 'BUY', 5, 2, 0, 1),
  event('buy-4', 'BUY', 5, 4, 0, 2),
  event('sell-3', 'SELL', 6, 5, 0, 3)
], { historyComplete: true });

assert.equal(multiple.trades[0].costBasisUsd, 14);
assert.equal(multiple.trades[0].pnlUsd, 16);
assert.equal(multiple.openPositions[0].quantity, 4);
console.log('PASS: Multiple buys with FIFO cost basis');

// Reject sale if earlier purchase history is unavailable.
const incomplete = reconstructFifoTrades([
  event('sell-4', 'SELL', 5, 3, 0, 1)
], { historyComplete: true });

assert.equal(incomplete.closedTrades, 0);
assert.equal(incomplete.historyVerified, false);
assert.equal(incomplete.rejectedCount, 1);
console.log('PASS: Missing purchase history rejected');

// Reject an unverified swap.
const bad = event('buy-5', 'BUY', 10, 2, 0, 1);
bad.verification.dexInstructionVerified = false;

const unverified = reconstructFifoTrades(
  [bad],
  { historyComplete: true }
);

assert.equal(unverified.historyVerified, false);
assert.equal(unverified.rejectedCount, 1);
console.log('PASS: Unverified transaction rejected');

// Incomplete monitoring history must not qualify.
const incompleteHistory = reconstructFifoTrades([
  event('buy-6', 'BUY', 10, 2, 0, 1)
], { historyComplete: false });

assert.equal(incompleteHistory.historyVerified, false);
console.log('PASS: Incomplete history cannot be verified');

console.log('\nAll FIFO tests passed.');


// Even a valid-looking single BUY cannot certify complete history.
const buyOnly = reconstructFifoTrades([
  event('buy-only', 'BUY', 10, 2, 0, 1)
], { historyComplete: true });

assert.equal(buyOnly.historyVerified, false);
assert.equal(buyOnly.historyVerificationStatus, 'PENDING_COVERAGE_AUDIT');
console.log('PASS: Single BUY cannot certify complete wallet history');
