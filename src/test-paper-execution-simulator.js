import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { CONFIG } from './config.js';
import { executeDelayedPaperEntry } from './paper-execution-simulator.js';

const fixedNow = new Date('2026-11-10T10:00:00.000Z');

function setup() {
  const database = new Database(':memory:');

  database.exec(`
    CREATE TABLE system_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE signals (
      id INTEGER PRIMARY KEY,
      token_address TEXT NOT NULL,
      validation_status TEXT NOT NULL,
      strategy TEXT NOT NULL DEFAULT 'LEGACY'
    );

    CREATE TABLE paper_positions (
      id TEXT PRIMARY KEY,
      token_address TEXT NOT NULL,
      symbol TEXT,
      entry_price REAL NOT NULL,
      quantity REAL NOT NULL,
      cost_basis_usd REAL NOT NULL,
      opened_at TEXT NOT NULL,
      last_price REAL,
      highest_price REAL,
      status TEXT NOT NULL,
      strategy TEXT NOT NULL DEFAULT 'LEGACY'
    );

    CREATE TABLE paper_trades (
      id TEXT PRIMARY KEY,
      token_address TEXT NOT NULL,
      symbol TEXT,
      entry_price REAL NOT NULL,
      exit_price REAL NOT NULL,
      invested_usd REAL NOT NULL,
      proceeds_usd REAL NOT NULL,
      pnl_usd REAL NOT NULL,
      pnl_pct REAL NOT NULL,
      fees_usd REAL NOT NULL,
      reason TEXT,
      opened_at TEXT NOT NULL,
      closed_at TEXT NOT NULL,
      strategy TEXT NOT NULL DEFAULT 'LEGACY'
    );
  `);

  const initial = {
    tradingMode: 'PAPER',
    liveTradingEnabled: false,
    transactionSigningEnabled: false,
    paperBalanceUsd: 1000,
    realizedPnlUsd: 0,
    dailyRealizedPnlUsd: 0,
    paperRunning: true
  };

  const insert = database.prepare(
    'INSERT INTO system_state (key,value) VALUES (?,?)'
  );

  for (const [key, value] of Object.entries(initial)) {
    insert.run(key, JSON.stringify(value));
  }

  database.prepare(`
    INSERT INTO signals
    (id, token_address, validation_status, strategy)
    VALUES (1, 'TEST_TOKEN', 'PAPER_APPROVED', 'SMART_MONEY')
  `).run();

  return database;
}

function config() {
  return {
    ...CONFIG,
    trading: {
      ...CONFIG.trading,
      executionDelayMinMs: 5000,
      executionDelayMaxMs: 30000,
      maxQuoteAgeMs: 15000,
      minLiquidityUsd: 1000
    }
  };
}

function countPositions(database) {
  return database.prepare(
    'SELECT COUNT(*) AS n FROM paper_positions'
  ).get().n;
}

function setState(database, key, value) {
  database.prepare(
    'UPDATE system_state SET value = ? WHERE key = ?'
  ).run(JSON.stringify(value), key);
}

function successfulQuote(price = 2, liquidity = 5000) {
  return {
    fetchedAt: fixedNow.toISOString(),
    prices: {
      TEST_TOKEN: {
        priceUsd: price,
        liquidityUsd: liquidity,
        symbol: 'TEST',
        source: 'TEST'
      }
    }
  };
}

function baseArgs(database, overrides = {}) {
  return {
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    symbol: 'TEST',
    marketPrice: 1,
    config: config(),
    priceProvider: async () => successfulQuote(),
    delayProvider: () => 7000,
    sleepImpl: async () => {},
    nowProvider: () => new Date(fixedNow),
    ...overrides
  };
}

test('delayed entry uses fresh post-delay price and records execution details', async () => {
  const database = setup();
  let delayCompleted = false;

  const result = await executeDelayedPaperEntry(
    baseArgs(database, {
      sleepImpl: async ms => {
        assert.equal(ms, 7000);
        delayCompleted = true;
      },
      priceProvider: async () => {
        assert.equal(delayCompleted, true);
        return successfulQuote(2);
      }
    })
  );

  assert.equal(result.delayMs, 7000);
  assert.equal(result.marketPriceUsd, 2);
  assert.ok(Math.abs(result.entryPrice - 2.04) < 1e-10);
  assert.ok(result.feesUsd > 0);
  assert.equal(countPositions(database), 1);

  const detail = database.prepare(
    'SELECT * FROM paper_execution_details WHERE signal_id = 1'
  ).get();

  assert.equal(detail.delay_ms, 7000);
  assert.equal(detail.quote_price_usd, 2);
  assert.equal(detail.entry_price_usd, result.entryPrice);
  assert.equal(detail.source, 'TEST');

  database.close();
});

test('stale execution quote is rejected without opening a position', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperEntry(baseArgs(database, {
      priceProvider: async () => ({
        fetchedAt: new Date(fixedNow.getTime() - 20000).toISOString(),
        prices: {
          TEST_TOKEN: {
            priceUsd: 2,
            liquidityUsd: 5000
          }
        }
      })
    })),
    /stale/
  );

  assert.equal(countPositions(database), 0);
  database.close();
});

test('insufficient liquidity rejects entry', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperEntry(
      baseArgs(database, {
        priceProvider: async () => successfulQuote(2, 10)
      })
    ),
    /liquidity/
  );

  assert.equal(countPositions(database), 0);
  database.close();
});

test('pausing paper trading during delay prevents entry', async () => {
  const database = setup();
  let priceFetched = false;

  await assert.rejects(
    executeDelayedPaperEntry(
      baseArgs(database, {
        sleepImpl: async () => {
          setState(database, 'paperRunning', false);
        },
        priceProvider: async () => {
          priceFetched = true;
          return successfulQuote();
        }
      })
    ),
    /safety check/
  );

  assert.equal(priceFetched, false);
  assert.equal(countPositions(database), 0);
  database.close();
});

test('duplicate signal cannot execute while first signal is waiting', async () => {
  const database = setup();

  let release;
  const waiting = new Promise(resolve => {
    release = resolve;
  });

  const first = executeDelayedPaperEntry(
    baseArgs(database, {
      sleepImpl: () => waiting
    })
  );

  await new Promise(resolve => setImmediate(resolve));

  await assert.rejects(
    executeDelayedPaperEntry(baseArgs(database)),
    /UNIQUE constraint/
  );

  release();
  await first;

  assert.equal(countPositions(database), 1);
  database.close();
});

test('delay outside configured 5–30 second range is rejected', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperEntry(
      baseArgs(database, {
        delayProvider: () => 4000
      })
    ),
    /Invalid simulated execution delay/
  );

  assert.equal(countPositions(database), 0);
  database.close();
});
