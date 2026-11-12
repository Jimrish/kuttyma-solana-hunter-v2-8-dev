import assert from 'node:assert/strict';

import {
  inspectPumpSwapBuyExactQuoteIn,
  inspectPumpSwapV1
} from '../pumpswap-decoder.js';

import {
  wallet,
  makeTx
} from './pumpswap-buy-fixture.js';

// 1. Exact input accounting, two fee destinations and WSOL receipt.
const good = inspectPumpSwapBuyExactQuoteIn(makeTx(), wallet);

assert.equal(good.candidate, true);
assert.equal(good.verifiedTrade, false);
assert.equal(good.walletSide, 'SELL');
assert.equal(good.spent.amountRaw, '10000');
assert.equal(good.received.amountRaw, '1200');
assert.equal(good.quoteFeeDistributions.length, 2);
assert.equal(good.evidence.temporaryWsolReceiptLifecycleVerified, true);
console.log('PASS: exact quote input, fee distributions and WSOL receipt');

// 2. Dispatcher selects the new decoder.
const dispatched = inspectPumpSwapV1(makeTx(), wallet);
assert.equal(dispatched.candidate, true);
assert.equal(dispatched.status, good.status);
console.log('PASS: PumpSwap dispatcher selects buy_exact_quote_in');

// 3. Input transfer sum mismatch.
const badTotal = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ fee2: 400n }),
  wallet
);
assert.equal(badTotal.candidate, false);
console.log('PASS: quote input transfer sum mismatch rejected');

// 4. Wallet quote balance mismatch.
const badBalance = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ quoteDecrease: 9999n }),
  wallet
);
assert.equal(badBalance.candidate, false);
console.log('PASS: quote balance mismatch rejected');

// 5. Missing WSOL receipt transfer.
const missingOutput = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ includeOutput: false }),
  wallet
);
assert.equal(missingOutput.candidate, false);
console.log('PASS: missing WSOL receipt rejected');

// 6. Output below instruction minimum.
const belowMinimum = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ output: 1000n, minimum: 1100n }),
  wallet
);
assert.equal(belowMinimum.candidate, false);
console.log('PASS: minimum WSOL output violation rejected');

// 7. Missing temporary account closure.
const missingClose = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ includeClose: false }),
  wallet
);
assert.equal(missingClose.candidate, false);
console.log('PASS: missing WSOL close rejected');

// 8. Missing account initialization.
const missingInit = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ includeInitialization: false }),
  wallet
);
assert.equal(missingInit.candidate, false);
console.log('PASS: missing WSOL account initialization rejected');

// 9. Non-zero temporary account post-balance.
const unclosed = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ wsolPostBalance: 1 }),
  wallet
);
assert.equal(unclosed.candidate, false);
console.log('PASS: non-zero temporary WSOL post-balance rejected');

// 10. Unsupported option encoding.
const badFlag = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ flag: 3 }),
  wallet
);
assert.equal(badFlag.candidate, false);
console.log('PASS: unsupported option encoding rejected');

// 11. Failed transaction.
const failed = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ err: { InstructionError: [2, 'Custom'] } }),
  wallet
);
assert.equal(failed.status, 'FAILED');
console.log('PASS: failed transaction rejected');

// 12. Missing signer.
const noSigner = inspectPumpSwapBuyExactQuoteIn(
  makeTx({ signer: false }),
  wallet
);
assert.equal(noSigner.candidate, false);
console.log('PASS: missing signer rejected');

console.log('\nAll buy_exact_quote_in tests passed.');
