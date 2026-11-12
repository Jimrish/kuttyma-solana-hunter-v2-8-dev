import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getHistoricalSolUsd
} from '../historical-price-provider.js';

const timestamp = 1794231733;
const coin = 'solana:So11111111111111111111111111111111111111112';

function mockFetch(data, status = 200) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data
  });
}

function validResponse(overrides = {}) {
  return {
    coins: {
      [coin]: {
        price: 86.33244611844088,
        timestamp: timestamp - 20,
        confidence: 0.99,
        ...overrides
      }
    }
  };
}

test('accepts historical SOL price within confidence and time limits', async () => {
  const result = await getHistoricalSolUsd(timestamp, {
    fetchImpl: mockFetch(validResponse())
  });

  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.source, 'DEFILLAMA');
  assert.equal(result.priceUsd, '86.33244611844088');
  assert.equal(result.confidence, 0.99);
  assert.equal(result.differenceSeconds, 20);
});

test('rejects confidence below threshold', async () => {
  const result = await getHistoricalSolUsd(timestamp, {
    fetchImpl: mockFetch(validResponse({ confidence: 0.90 }))
  });

  assert.equal(result.status, 'REJECTED');
  assert.match(result.reason, /confidence/i);
});

test('rejects price outside timestamp window', async () => {
  const result = await getHistoricalSolUsd(timestamp, {
    fetchImpl: mockFetch(validResponse({
      timestamp: timestamp - 61
    }))
  });

  assert.equal(result.status, 'REJECTED');
  assert.match(result.reason, /timestamp/i);
});

test('returns unavailable when historical price is missing', async () => {
  const result = await getHistoricalSolUsd(timestamp, {
    fetchImpl: mockFetch({ coins: {} })
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('returns unavailable on HTTP rate limiting', async () => {
  const result = await getHistoricalSolUsd(
    timestamp,
    { fetchImpl: mockFetch({}, 429) }
  );

  assert.equal(result.status, 'UNAVAILABLE');
  assert.match(result.reason, /429/);
});

test('rejects invalid timestamps', async () => {
  await assert.rejects(
    () => getHistoricalSolUsd(0),
    /Unix timestamp/
  );
});

test('rejects malformed price evidence', async () => {
  const result = await getHistoricalSolUsd(timestamp, {
    fetchImpl: mockFetch(validResponse({ price: -1 }))
  });

  assert.equal(result.status, 'REJECTED');
});
