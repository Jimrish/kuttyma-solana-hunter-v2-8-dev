import fs from 'node:fs';
import { getSolanaTokenPrices } from './paper-price-provider.js';
import { CONFIG } from './config.js';

const TARGETS = [
  { label: '1m', ms: 60_000 },
  { label: '3m', ms: 180_000 },
  { label: '5m', ms: 300_000 },
  { label: '10m', ms: 600_000 }
];

const MAX_CANDIDATES = 30;
const SAMPLE_TOLERANCE_MS = 90_000;

export function createMomentumOutcomeTracker({
  priceProvider = getSolanaTokenPrices,
  outputPath = `data/momentum-outcomes-${Date.now()}.jsonl`
} = {}) {
  const candidates = new Map();
  let polling = false;
  let errors = 0;

  function record(event) {
    fs.mkdirSync('data', { recursive: true });
    fs.appendFileSync(outputPath, JSON.stringify(event) + '\n');
    console.log('[MOMENTUM OUTCOME]', event.type,
      event.tokenAddress?.slice(0, 10), event.target || '');
  }

  async function observe(ranking) {
    if (polling) return;
    polling = true;

    try {
      for (const item of ranking) {
        if (
          item.score < 70 ||
          item.confidence !== 'BUILDING' ||
          candidates.has(item.pool)
        ) continue;

        if (candidates.size >= MAX_CANDIDATES) continue;

        if ([...candidates.values()].some(
          c => c.tokenAddress === item.tokenAddress
        )) continue;

        candidates.set(item.pool, {
          pool: item.pool,
          tokenAddress: item.tokenAddress,
          score: item.score,
          detectedAt: Date.now(),
          baselinePrice: null,
          baselineAt: null,
          baselineLiquidityUsd: null,
          samples: {}
        });
      }

      const active = [...candidates.values()].filter(c =>
        !TARGETS.every(t => c.samples[t.label])
      );

      if (!active.length) return;

      const requiredPoolAddresses = Object.fromEntries(
        active.map(c => [c.tokenAddress, c.pool])
      );

      const result = await priceProvider(
        active.map(c => c.tokenAddress),
        {
          minLiquidityUsd: 0,
          timeoutMs: 10000,
          requiredPoolAddresses
        }
      );

      const fetchedAt = Date.parse(result.fetchedAt);

      if (!Number.isFinite(fetchedAt)) {
        throw new Error('Invalid price-provider timestamp');
      }

      for (const c of active) {
        const quote = result.prices?.[c.tokenAddress];

        if (
          !quote ||
          quote.pairAddress !== c.pool ||
          !(Number(quote.priceUsd) > 0)
        ) continue;

        const price = Number(quote.priceUsd);

        if (c.baselinePrice === null) {
          c.baselinePrice = price;
          c.baselineAt = fetchedAt;
          c.baselineLiquidityUsd = Number(quote.liquidityUsd || 0);

          record({
            type: 'BASELINE',
            tokenAddress: c.tokenAddress,
            pool: c.pool,
            score: c.score,
            timestamp: new Date(fetchedAt).toISOString(),
            priceUsd: price,
            liquidityUsd: c.baselineLiquidityUsd
          });

          continue;
        }

        const elapsed = fetchedAt - c.baselineAt;

        for (const target of TARGETS) {
          if (c.samples[target.label] || elapsed < target.ms) continue;

          if (elapsed > target.ms + SAMPLE_TOLERANCE_MS) {
            c.samples[target.label] = 'MISSED';

            record({
              type: 'SAMPLE_MISSED',
              tokenAddress: c.tokenAddress,
              pool: c.pool,
              target: target.label,
              elapsedSeconds: Math.round(elapsed / 1000)
            });

            continue;
          }

          const grossPct =
            ((price / c.baselinePrice) - 1) * 100;

          const trading = CONFIG.trading;
          const slip = Math.max(
            0, Number(trading.slippagePct) || 0
          ) / 100;
          const fee = Math.max(
            0, Number(trading.feePctPerSide) || 0
          ) / 100;

          const netPct = (
            (
              price * (1 - slip) * (1 - fee)
            ) /
            (
              c.baselinePrice * (1 + slip) * (1 + fee)
            ) - 1
          ) * 100;

          c.samples[target.label] = 'RECORDED';

          record({
            type: 'OUTCOME',
            tokenAddress: c.tokenAddress,
            pool: c.pool,
            score: c.score,
            target: target.label,
            timestamp: new Date(fetchedAt).toISOString(),
            elapsedSeconds: Math.round(elapsed / 1000),
            baselinePriceUsd: c.baselinePrice,
            observedPriceUsd: price,
            grossReturnPct: Number(grossPct.toFixed(3)),
            estimatedNetReturnPct: Number(netPct.toFixed(3)),
            liquidityUsd: Number(quote.liquidityUsd || 0)
          });
        }
      }
    } catch (error) {
      errors++;
      console.error('[OUTCOME TRACKER ERROR]', error.message);
    } finally {
      polling = false;
    }
  }

  function summary() {
    const all = [...candidates.values()];

    return {
      outputPath,
      candidatesTracked: all.length,
      baselinesCaptured: all.filter(
        c => c.baselinePrice !== null
      ).length,
      completedCandidates: all.filter(
        c => TARGETS.every(t => c.samples[t.label])
      ).length,
      outcomeSamples: all.reduce(
        (sum, c) => sum + Object.values(c.samples)
          .filter(v => v === 'RECORDED').length,
        0
      ),
      missedSamples: all.reduce(
        (sum, c) => sum + Object.values(c.samples)
          .filter(v => v === 'MISSED').length,
        0
      ),
      errors
    };
  }

  return { observe, summary };
}
