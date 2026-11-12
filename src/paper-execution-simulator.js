import { randomInt, randomUUID } from 'node:crypto';
import { getSolanaTokenPrices } from './paper-price-provider.js';
import {
  openPaperPosition,
  ensurePaperExecutionTable
} from './paper-trading-engine.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function readState(database, key) {
  const row = database.prepare(
    'SELECT value FROM system_state WHERE key = ?'
  ).get(key);

  if (!row) throw new Error(`Missing system state: ${key}`);
  return JSON.parse(row.value);
}

function assertSafety(database) {
  if (
    readState(database, 'tradingMode') !== 'PAPER' ||
    readState(database, 'liveTradingEnabled') !== false ||
    readState(database, 'transactionSigningEnabled') !== false ||
    readState(database, 'paperRunning') !== true
  ) {
    throw new Error('Paper execution safety check failed');
  }
}

function ensureExecutionTables(database) {
  ensurePaperExecutionTable(database);

  database.exec(`
    CREATE TABLE IF NOT EXISTS paper_execution_claims (
      signal_id INTEGER PRIMARY KEY,
      token_address TEXT NOT NULL UNIQUE,
      claim_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS paper_execution_details (
      signal_id INTEGER PRIMARY KEY,
      delay_ms INTEGER NOT NULL,
      signal_price_usd REAL,
      quote_price_usd REAL NOT NULL,
      quote_age_ms INTEGER NOT NULL,
      liquidity_usd REAL NOT NULL,
      entry_price_usd REAL NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      pair_address TEXT
    );
  `);

  const columns = database.prepare(
    'PRAGMA table_info(paper_execution_details)'
  ).all();

  if (!columns.some(column => column.name === 'pair_address')) {
    database.exec(
      'ALTER TABLE paper_execution_details ADD COLUMN pair_address TEXT'
    );
  }
}

function reserveSignal(database, signalId, tokenAddress, now) {
  const claimToken = randomUUID();
  const expiresAt = new Date(now.getTime() + 120000).toISOString();

  const reserve = database.transaction(() => {
    database.prepare(`
      DELETE FROM paper_execution_claims
      WHERE expires_at <= ?
    `).run(now.toISOString());

    if (database.prepare(`
      SELECT 1 FROM paper_signal_executions WHERE signal_id = ?
    `).get(signalId)) {
      throw new Error('Signal already executed');
    }

    if (database.prepare(`
      SELECT 1 FROM paper_positions
      WHERE token_address = ? AND status = 'OPEN'
    `).get(tokenAddress)) {
      throw new Error('Token already has an open paper position');
    }

    database.prepare(`
      INSERT INTO paper_execution_claims
      (signal_id, token_address, claim_token, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      signalId, tokenAddress, claimToken,
      now.toISOString(), expiresAt
    );
  });

  reserve();
  return claimToken;
}

export async function executeDelayedPaperEntry({
  database,
  signalId,
  tokenAddress,
  symbol,
  marketPrice,
  config,
  priceProvider = getSolanaTokenPrices,
  delayProvider = (min, max) => randomInt(min, max + 1),
  sleepImpl = sleep,
  nowProvider = () => new Date()
}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid database required');
  }

  if (!Number.isInteger(signalId) || signalId < 1 || !tokenAddress) {
    throw new Error('Invalid paper signal');
  }

  const trading = config?.trading;
  if (!trading) throw new Error('Trading configuration required');

  assertSafety(database);
  ensureExecutionTables(database);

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
  const claimToken = reserveSignal(
    database, signalId, tokenAddress, initialTime
  );

  try {
    const delayMs = delayProvider(minDelay, maxDelay);

    if (
      !Number.isInteger(delayMs) ||
      delayMs < minDelay ||
      delayMs > maxDelay
    ) {
      throw new Error('Invalid simulated execution delay');
    }

    await sleepImpl(delayMs);

    // Recheck safety after the simulated delay.
    assertSafety(database);

    // Another worker may have opened the token while we waited.
    if (database.prepare(`
      SELECT 1 FROM paper_positions
      WHERE token_address = ? AND status = 'OPEN'
    `).get(tokenAddress)) {
      throw new Error('Token acquired an open position during delay');
    }

    // Resolve the originating pool from the exact approved signal.
    const signal = database.prepare(`
      SELECT pool_address
      FROM signals
      WHERE id = ? AND token_address = ?
    `).get(signalId, tokenAddress);

    if (!signal?.pool_address) {
      throw new Error('Signal has no verified originating pool address');
    }

    // Fetch the execution quote only from the originating pool.
    const response = await priceProvider([tokenAddress], {
      minLiquidityUsd: trading.minLiquidityUsd ?? 0,
      requiredPoolAddresses: {
        [tokenAddress]: signal.pool_address
      }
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
      throw new Error('Fresh execution quote unavailable or stale');
    }

    const quote = response?.prices?.[tokenAddress];
    const price = Number(quote?.priceUsd);
    const liquidity = Number(quote?.liquidityUsd);

    if (quote?.pairAddress !== signal.pool_address) {
      throw new Error('Entry quote pool does not match originating signal pool');
    }

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('Invalid execution price');
    }

    if (
      !Number.isFinite(liquidity) ||
      liquidity < (trading.minLiquidityUsd ?? 0)
    ) {
      throw new Error('Insufficient execution liquidity');
    }

    const opened = openPaperPosition({
      database,
      signalId,
      tokenAddress,
      symbol: quote.symbol || symbol,
      marketPrice: price,
      config,
      now: executionTime.toISOString()
    });

    database.prepare(`
      INSERT INTO paper_execution_details (
        signal_id, delay_ms, signal_price_usd,
        quote_price_usd, quote_age_ms, liquidity_usd,
        entry_price_usd, source, created_at, pair_address
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      signalId,
      delayMs,
      Number.isFinite(Number(marketPrice)) ? Number(marketPrice) : null,
      price,
      quoteAgeMs,
      liquidity,
      opened.entryPrice,
      quote.source || 'DEXSCREENER',
      executionTime.toISOString(),
      quote.pairAddress
    );

    return {
      ...opened,
      delayMs,
      quoteAgeMs,
      marketPriceUsd: price,
      liquidityUsd: liquidity
    };
  } finally {
    database.prepare(`
      DELETE FROM paper_execution_claims
      WHERE signal_id = ? AND claim_token = ?
    `).run(signalId, claimToken);
  }
}
