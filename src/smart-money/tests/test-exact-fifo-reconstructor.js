import test from 'node:test';
import assert from 'node:assert/strict';

import {
  reconstructExactFifoTrades
} from '../exact-fifo-reconstructor.js';

const verification = {
  transactionSucceeded: true,
  dexInstructionVerified: true,
  walletBalanceVerified: true,
  historicalPriceVerified: true,
  feeEvidenceVerified: true
};

function event({
  eventId,
  signature,
  side,
  quantityRaw,
  considerationUsd,
  feeUsd = '0.000000000000',
  sequence,
  tokenAddress = 'TOKEN_A',
  tokenDecimals = 6
}) {
  return {
    eventId,
    signature,
    side,
    tokenAddress,
    quantityRaw,
    tokenDecimals,
    considerationUsd,
    feeUsd,
    sequence,
    canonicalOrder: {
      slot: 500,
      transactionIndex: sequence,
      instructionIndex: 0,
      eventIndex: 0
    },
    timestamp: `2026-01-01T00:00:${String(sequence).padStart(2, '0')}Z`,
    priceSource: 'TEST_HISTORICAL',
    verification: { ...verification }
  };
}

test('reconstructs a profitable full FIFO trade exactly', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      sequence: 1
    }),
    event({
      eventId: 'sell1',
      signature: 'sig-sell',
      side: 'SELL',
      quantityRaw: '1000000',
      considerationUsd: '15.000000000000',
      sequence: 2
    })
  ]);

  assert.equal(result.closedTrades, 1);
  assert.equal(result.netPnlUsd, '5.000000000000');
  assert.equal(result.trades[0].costBasisUsd, '10.000000000000');
  assert.equal(result.trades[0].proceedsUsd, '15.000000000000');
  assert.equal(result.trades[0].verified, false);
});

test('includes buy and sell fees in net P&L', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      feeUsd: '0.100000000000',
      sequence: 1
    }),
    event({
      eventId: 'sell1',
      signature: 'sig-sell',
      side: 'SELL',
      quantityRaw: '1000000',
      considerationUsd: '15.000000000000',
      feeUsd: '0.200000000000',
      sequence: 2
    })
  ]);

  assert.equal(result.netPnlUsd, '4.700000000000');
  assert.equal(result.totalFeesUsd, '0.300000000000');
});

test('allocates multiple purchase lots using FIFO', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy1',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      sequence: 1
    }),
    event({
      eventId: 'buy2',
      signature: 'sig-buy2',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '20.000000000000',
      sequence: 2
    }),
    event({
      eventId: 'sell1',
      signature: 'sig-sell',
      side: 'SELL',
      quantityRaw: '1500000',
      considerationUsd: '30.000000000000',
      sequence: 3
    })
  ]);

  assert.equal(result.trades[0].costBasisUsd, '20.000000000000');
  assert.equal(result.trades[0].quantityRaw, '1500000');
  assert.equal(result.openPositions[0].quantityRaw, '500000');
  assert.deepEqual(
    result.trades[0].entrySignatures,
    ['sig-buy1', 'sig-buy2']
  );
});

test('preserves exact cost basis after a partial sale', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy',
      side: 'BUY',
      quantityRaw: '3000000',
      considerationUsd: '10.000000000000',
      sequence: 1
    }),
    event({
      eventId: 'sell1',
      signature: 'sig-sell',
      side: 'SELL',
      quantityRaw: '1000000',
      considerationUsd: '5.000000000000',
      sequence: 2
    })
  ]);

  assert.equal(result.trades[0].costBasisUsd, '3.333333333333');
  assert.equal(result.openPositions[0].remainingCostBasisUsd, '6.666666666667');
});

test('rejects a sale when verified inventory is insufficient', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      sequence: 1
    }),
    event({
      eventId: 'sell1',
      signature: 'sig-sell',
      side: 'SELL',
      quantityRaw: '2000000',
      considerationUsd: '30.000000000000',
      sequence: 2
    })
  ]);

  assert.equal(result.closedTrades, 0);
  assert.equal(result.rejectedCount, 1);
  assert.equal(result.openPositions[0].quantityRaw, '1000000');
});

test('rejects events without independent fee verification', () => {
  const invalid = event({
    eventId: 'buy1',
    signature: 'sig-buy',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.000000000000',
    sequence: 1
  });

  invalid.verification.feeEvidenceVerified = false;

  const result = reconstructExactFifoTrades([invalid]);

  assert.equal(result.closedTrades, 0);
  assert.equal(result.rejectedCount, 1);
});

test('rejects duplicate event IDs', () => {
  const first = event({
    eventId: 'same',
    signature: 'sig-buy',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.000000000000',
    sequence: 1
  });

  const second = {
    ...first,
    signature: 'sig-buy-2',
    sequence: 2,
    canonicalOrder: {
      slot: 500,
      transactionIndex: 2,
      instructionIndex: 0,
      eventIndex: 0
    }
  };

  const result = reconstructExactFifoTrades([first, second]);

  assert.equal(result.rejectedCount, 1);
  assert.equal(result.openPositions[0].quantityRaw, '1000000');
});

test('never claims complete history proves verification', () => {
  const result = reconstructExactFifoTrades([], {
    historyComplete: true
  });

  assert.equal(result.historyCompleteClaimed, true);
  assert.equal(result.historyVerified, false);
  assert.equal(result.historyVerificationStatus, 'PENDING_COVERAGE_AUDIT');
});

test('rejects invalid USD precision', () => {
  const invalid = event({
    eventId: 'buy1',
    signature: 'sig-buy',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.1234567890123',
    sequence: 1
  });

  const result = reconstructExactFifoTrades([invalid]);

  assert.equal(result.rejectedCount, 1);
});

test('rejects token decimal mismatch for the same mint', () => {
  const result = reconstructExactFifoTrades([
    event({
      eventId: 'buy1',
      signature: 'sig-buy',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      sequence: 1,
      tokenDecimals: 6
    }),
    event({
      eventId: 'buy2',
      signature: 'sig-buy2',
      side: 'BUY',
      quantityRaw: '1000000',
      considerationUsd: '10.000000000000',
      sequence: 2,
      tokenDecimals: 9
    })
  ]);

  assert.equal(result.rejectedCount, 1);
  assert.equal(result.openPositions[0].quantityRaw, '1000000');
});


test('orders events by canonical chain order, not timestamps or sequence', () => {
  const buy = event({
    eventId: 'buy-canonical',
    signature: 'sig-buy-canonical',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.000000000000',
    sequence: 2
  });

  const sell = event({
    eventId: 'sell-canonical',
    signature: 'sig-sell-canonical',
    side: 'SELL',
    quantityRaw: '1000000',
    considerationUsd: '15.000000000000',
    sequence: 1
  });

  buy.canonicalOrder = {
    slot: 700,
    transactionIndex: 10,
    instructionIndex: 0,
    eventIndex: 0
  };

  sell.canonicalOrder = {
    slot: 700,
    transactionIndex: 11,
    instructionIndex: 0,
    eventIndex: 0
  };

  // Deliberately make timestamps contradict chain order.
  buy.timestamp = '2026-01-01T00:00:30Z';
  sell.timestamp = '2026-01-01T00:00:01Z';

  const result = reconstructExactFifoTrades([sell, buy]);

  assert.equal(result.closedTrades, 1);
  assert.equal(result.trades[0].costBasisUsd, '10.000000000000');
  assert.equal(result.trades[0].pnlUsd, '5.000000000000');
});

test('rejects both events with the same canonical position', () => {
  const first = event({
    eventId: 'duplicate-order-a',
    signature: 'sig-a',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.000000000000',
    sequence: 1
  });

  const second = event({
    eventId: 'duplicate-order-b',
    signature: 'sig-b',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '20.000000000000',
    sequence: 2
  });

  second.canonicalOrder = { ...first.canonicalOrder };

  const result = reconstructExactFifoTrades([first, second]);

  assert.equal(result.rejectedCount, 2);
  assert.equal(result.closedTrades, 0);
  assert.equal(result.openPositions.length, 0);
  assert.ok(result.rejectedEvents.every(
    item => item.reason === 'Duplicate canonical event position'
  ));
});

test('rejects events missing canonical ordering evidence', () => {
  const invalid = event({
    eventId: 'missing-order',
    signature: 'sig-missing-order',
    side: 'BUY',
    quantityRaw: '1000000',
    considerationUsd: '10.000000000000',
    sequence: 1
  });

  delete invalid.canonicalOrder;

  const result = reconstructExactFifoTrades([invalid]);

  assert.equal(result.rejectedCount, 1);
  assert.equal(result.closedTrades, 0);
  assert.match(
    result.rejectedEvents[0].reason,
    /canonical event ordering/
  );
});
