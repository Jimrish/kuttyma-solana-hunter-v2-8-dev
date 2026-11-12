import test from 'node:test';
import assert from 'node:assert/strict';

import { discoverSolanaCandidates } from './solana-market-discovery.js';

const TOKEN = '11111111111111111111111111111111';

test('discovers Solana profiles and enriches market metrics', async () => {
  const fetchImpl = async url => {
    if (url.includes('token-profiles/latest/v1')) {
      return {
        ok: true,
        json: async () => [
          { chainId: 'solana', tokenAddress: TOKEN },
          { chainId: 'ethereum', tokenAddress: TOKEN },
          { chainId: 'solana', tokenAddress: 'invalid' }
        ]
      };
    }

    return {
      ok: true,
      json: async () => [{
        chainId: 'solana',
        baseToken: { address: TOKEN, symbol: 'TEST' },
        priceUsd: '1.25',
        liquidity: { usd: 50000 },
        volume: { h24: 30000 },
        txns: { h24: { buys: 150, sells: 100 } },
        priceChange: { h24: 12 },
        pairCreatedAt: Date.now() - 3600000,
        pairAddress: 'TEST_POOL'
      }]
    };
  };

  const result = await discoverSolanaCandidates({ fetchImpl });

  assert.equal(result.discoveredTokenCount, 1);
  assert.equal(result.pricedTokenCount, 1);
  assert.equal(result.candidates[0].symbol, 'TEST');
  assert.equal(result.candidates[0].volume24hUsd, 30000);
  assert.equal(result.candidates[0].buys24h, 150);
  assert.equal(result.candidates[0].sells24h, 100);
  assert.equal(result.candidates[0].priceChange24hPct, 12);
});

test('rejects invalid discovery limits', async () => {
  await assert.rejects(
    discoverSolanaCandidates({ limit: 0 }),
    /limit must be between 1 and 300/
  );
});

test('rejects failed profile requests', async () => {
  await assert.rejects(
    discoverSolanaCandidates({
      fetchImpl: async () => ({ ok: false, status: 503 })
    }),
    /profile HTTP 503/
  );
});
