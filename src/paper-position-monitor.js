import { getSolanaTokenPrices } from './paper-price-provider.js';
import { evaluatePaperExit } from './paper-risk-manager.js';
import { executeDelayedPaperExit } from './paper-exit-simulator.js';

export async function monitorPaperPositions({
  database,
  config,
  priceProvider = getSolanaTokenPrices,
  now = new Date(),
  minLiquidityUsd = 0,
  maxQuoteAgeMs = 60000,
  delayProvider,
  sleepImpl,
  nowProvider
}) {
  const positions = database.prepare(`
    SELECT * FROM paper_positions
    WHERE status = 'OPEN'
    ORDER BY opened_at ASC
  `).all();

  if (!positions.length) {
    return {
      checked: 0,
      updated: 0,
      closed: 0,
      missingPrices: [],
      errors: []
    };
  }

  const addresses = [...new Set(
    positions.map(position => position.token_address)
  )];

  const result = {
    checked: positions.length,
    updated: 0,
    closed: 0,
    missingPrices: [],
    errors: []
  };

  let response;

  try {
    response = await priceProvider(addresses, { minLiquidityUsd });
  } catch (error) {
    result.errors.push({
      stage: 'PRICE_FETCH',
      error: String(error.message || error)
    });
    return result;
  }

  const fetchedAt = Date.parse(response?.fetchedAt || '');
  const quoteAge = now.getTime() - fetchedAt;

  // Allow a small tolerance because fetchedAt is stamped after
  // the network request, while now may have been captured before it.
  const futureToleranceMs = 5000;

  if (!Number.isFinite(fetchedAt) ||
      quoteAge < -futureToleranceMs ||
      quoteAge > maxQuoteAgeMs) {
    result.errors.push({
      stage: 'PRICE_FRESHNESS',
      error: 'Price response is missing, stale or from the future'
    });
    return result;
  }

  for (const position of positions) {
    const quote = response?.prices?.[position.token_address];
    const price = Number(quote?.priceUsd);

    if (!Number.isFinite(price) || price <= 0) {
      result.missingPrices.push(position.token_address);
      continue;
    }

    try {
      const exit = evaluatePaperExit({
        position,
        marketPrice: price,
        config,
        now
      });

      database.prepare(`
        UPDATE paper_positions
        SET last_price = ?, highest_price = MAX(highest_price, ?)
        WHERE id = ? AND status = 'OPEN'
      `).run(price, price, position.id);

      result.updated++;

      if (exit.shouldExit) {
        await executeDelayedPaperExit({
          database,
          positionId: position.id,
          config,
          reason: exit.reason,
          triggerPrice: price,
          priceProvider,
          delayProvider,
          sleepImpl,
          nowProvider
        });

        result.closed++;
      }
    } catch (error) {
      result.errors.push({
        positionId: position.id,
        error: String(error.message || error)
      });
    }
  }

  return result;
}
