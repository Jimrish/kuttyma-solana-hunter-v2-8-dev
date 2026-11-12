import { randomInt, randomUUID } from 'node:crypto';
import { getSolanaTokenPrices } from './paper-price-provider.js';
import { closePaperPosition } from './paper-trading-engine.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function readState(database, key) {
  const row = database.prepare(
    'SELECT value FROM system_state WHERE key = ?'
  ).get(key);

  if (!row) throw new Error(`Missing system state: ${key}`);
  return JSON.parse(row.value);
}

function assertPaperSafety(database) {
  if (
    readState(database, 'tradingMode') !== 'PAPER' ||
    readState(database, 'liveTradingEnabled') !== false ||
    readState(database, 'transactionSigningEnabled') !== false
  ) {
    throw new Error('Paper exit safety check failed');
  }
}

function ensureExitTables(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS paper_exit_claims (
      position_id TEXT PRIMARY KEY,
      claim_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS paper_exit_execution_details (
      position_id TEXT PRIMARY KEY,
      delay_ms INTEGER NOT NULL,
      trigger_price_usd REAL NOT NULL,
      quote_price_usd REAL NOT NULL,
      quote_age_ms INTEGER NOT NULL,
      exit_price_usd REAL NOT NULL,
      liquidity_usd REAL NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

export async function executeDelayedPaperExit({
  database,
  positionId,
  config,
  reason = 'MANUAL',
  priceProvider = getSolanaTokenPrices,
  delayProvider = (min, max) => randomInt(min, max + 1),
  sleepImpl = sleep,
  nowProvider = () => new Date(),
  triggerPrice
}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid database required');
  }

  if (!positionId || !config?.trading) {
    throw new Error('Position ID and trading configuration required');
  }

  if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
    throw new Error('Valid exit trigger price required');
  }

  assertPaperSafety(database);
  ensureExitTables(database);

  const position = database.prepare(`
    SELECT * FROM paper_positions
    WHERE id = ? AND status = 'OPEN'
  `).get(positionId);

  if (!position) throw new Error('Open paper position not found');

  const trading = config.trading;
  const minDelay = trading.executionDelayMinMs ?? 5000;
  const maxDelay = trading.executionDelayMaxMs ?? 30000;

  if (
    !Number.isInteger(minDelay) ||
    !Number.isInteger(maxDelay) ||
    minDelay < 5000 ||
    maxDelay > 30000 ||
    minDelay > maxDelay
  ) {
    throw new Error('Execution delay must remain within 5–30 seconds');
  }

  const initialTime = nowProvider();
  const claimToken = randomUUID();

  database.prepare(`
    DELETE FROM paper_exit_claims WHERE expires_at <= ?
  `).run(initialTime.toISOString());

  try {
    database.prepare(`
      INSERT INTO paper_exit_claims
      (position_id, claim_token, created_at, expires_at)
      VALUES (?, ?, ?, ?)
    `).run(
      positionId,
      claimToken,
      initialTime.toISOString(),
      new Date(initialTime.getTime() + 120000).toISOString()
    );
  } catch {
    throw new Error('Exit already pending for this position');
  }

  try {
    const delayMs = delayProvider(minDelay, maxDelay);

    if (
      !Number.isInteger(delayMs) ||
      delayMs < minDelay ||
      delayMs > maxDelay
    ) {
      throw new Error('Invalid simulated exit delay');
    }

    await sleepImpl(delayMs);

    assertPaperSafety(database);

    const current = database.prepare(`
      SELECT * FROM paper_positions
      WHERE id = ? AND status = 'OPEN'
    `).get(positionId);

    if (!current) throw new Error('Position is no longer open');

    const response = await priceProvider([current.token_address], {
      minLiquidityUsd: trading.minLiquidityUsd ?? 0
    });

    const executionTime = nowProvider();
    const fetchedAt = Date.parse(response?.fetchedAt || '');
    const quoteAgeMs = executionTime.getTime() - fetchedAt;
    const maxQuoteAgeMs = trading.maxQuoteAgeMs ?? 15000;

    if (
      !Number.isFinite(fetchedAt) ||
      quoteAgeMs < -5000 ||
      quoteAgeMs > maxQuoteAgeMs
    ) {
      throw new Error('Fresh exit quote unavailable or stale');
    }

    const quote = response?.prices?.[current.token_address];
    const price = Number(quote?.priceUsd);
    const liquidity = Number(quote?.liquidityUsd);

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('Invalid exit execution price');
    }

    if (
      !Number.isFinite(liquidity) ||
      liquidity < (trading.minLiquidityUsd ?? 0)
    ) {
      throw new Error('Insufficient exit liquidity');
    }

    // closePaperPosition applies adverse SELL slippage and exit fees.
    const closed = closePaperPosition({
      database,
      positionId,
      marketPrice: price,
      config,
      reason,
      now: executionTime.toISOString()
    });

    database.prepare(`
      INSERT INTO paper_exit_execution_details (
        position_id, delay_ms, trigger_price_usd,
        quote_price_usd, quote_age_ms, exit_price_usd,
        liquidity_usd, source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      positionId,
      delayMs,
      triggerPrice,
      price,
      quoteAgeMs,
      closed.exitPrice,
      liquidity,
      quote.source || 'DEXSCREENER',
      executionTime.toISOString()
    );

    return {
      ...closed,
      delayMs,
      quoteAgeMs,
      triggerPriceUsd: triggerPrice,
      marketPriceUsd: price,
      liquidityUsd: liquidity
    };
  } finally {
    database.prepare(`
      DELETE FROM paper_exit_claims
      WHERE position_id = ? AND claim_token = ?
    `).run(positionId, claimToken);
  }
}
