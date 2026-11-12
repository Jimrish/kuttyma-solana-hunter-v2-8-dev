import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { CONFIG } from './config.js';
import { executeDelayedPaperExit } from './paper-exit-simulator.js';

const fixedNow = new Date('2026-11-10T10:00:00.000Z');
const token = 'TEST_TOKEN';

function setup() {
  const database = new Database(':memory:');

  database.exec(`
    CREATE TABLE system_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT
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

    CREATE TABLE paper_signal_executions (
      signal_id INTEGER PRIMARY KEY,
      position_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      closed_at TEXT
    );
  `);

  const state = {
    tradingMode: 'PAPER',
    liveTradingEnabled: false,
    transactionSigningEnabled: false,
    paperRunning: false,
    paperBalanceUsd: 949.85,
    realizedPnlUsd: 0,
    dailyRealizedPnlUsd: 0
  };

  const insert = database.prepare(
    'INSERT INTO system_state (key,value) VALUES (?,?)'
  );

  for (const [key, value] of Object.entries(state)) {
    insert.run(key, JSON.stringify(value));
  }

  database.prepare(`
    INSERT INTO paper_positions (
      id, token_address, symbol, entry_price, quantity,
      cost_basis_usd, opened_at, last_price, highest_price, status
    ) VALUES ('pos-1', ?, 'TEST', 1, 50, 50.15, ?, 1, 1, 'OPEN')
  `).run(token, '2026-11-10T09:50:00.000Z');

  database.prepare(`
    INSERT INTO paper_signal_executions
    (signal_id, position_id, status, created_at)
    VALUES (1, 'pos-1', 'OPEN', '2026-11-10T09:50:00.000Z')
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

function readState(database, key) {
  return JSON.parse(
    database.prepare('SELECT value FROM system_state WHERE key = ?')
      .get(key).value
  );
}

function quote(price = 2, liquidity = 5000, fetchedAt = fixedNow.toISOString()) {
  return {
    fetchedAt,
    prices: {
      [token]: {
        priceUsd: price,
        liquidityUsd: liquidity,
        source: 'TEST'
      }
    }
  };
}

function args(database, overrides = {}) {
  return {
    database,
    positionId: 'pos-1',
    config: config(),
    reason: 'TAKE_PROFIT',
    triggerPrice: 1.25,
    priceProvider: async () => quote(),
    delayProvider: () => 7000,
    sleepImpl: async () => {},
    nowProvider: () => new Date(fixedNow),
    ...overrides
  };
}

test('SELL waits, fetches a fresh price and applies slippage and fees', async () => {
  const database = setup();
  let delayCompleted = false;

  const result = await executeDelayedPaperExit(args(database, {
    sleepImpl: async ms => {
      assert.equal(ms, 7000);
      delayCompleted = true;
    },
    priceProvider: async () => {
      assert.equal(delayCompleted, true);
      return quote(2);
    }
  }));

  const position = database.prepare(
    "SELECT status FROM paper_positions WHERE id='pos-1'"
  ).get();
  const trade = database.prepare('SELECT * FROM paper_trades').get();
  const detail = database.prepare(
    'SELECT * FROM paper_exit_execution_details WHERE position_id=?'
  ).get('pos-1');

  const expectedExitPrice = 2 * (1 - config().trading.slippagePct / 100);
  const expectedFees = 50.15 * 0 + (
    50 * expectedExitPrice * config().trading.feePctPerSide / 100
  ) + (50.15 - 50 * 1);

  assert.equal(result.delayMs, 7000);
  assert.equal(result.marketPriceUsd, 2);
  assert.equal(position.status, 'CLOSED');
  assert.equal(trade.reason, 'TAKE_PROFIT');
  assert.ok(Math.abs(trade.exit_price - expectedExitPrice) < 1e-10);
  assert.ok(Math.abs(trade.fees_usd - expectedFees) < 1e-8);
  assert.equal(detail.delay_ms, 7000);
  assert.equal(detail.trigger_price_usd, 1.25);
  assert.equal(detail.quote_price_usd, 2);
  assert.equal(detail.source, 'TEST');
  assert.ok(readState(database, 'paperBalanceUsd') > 949.85);
  assert.equal(readState(database, 'liveTradingEnabled'), false);
  assert.equal(readState(database, 'transactionSigningEnabled'), false);

  database.close();
});

test('stale post-delay quote leaves position open', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperExit(args(database, {
      priceProvider: async () => quote(
        2, 5000,
        new Date(fixedNow.getTime() - 20000).toISOString()
      )
    })),
    /stale/
  );

  assert.equal(
    database.prepare("SELECT status FROM paper_positions WHERE id='pos-1'").get().status,
    'OPEN'
  );
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM paper_trades').get().n, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM paper_exit_claims').get().n, 0);

  database.close();
});

test('missing price or insufficient liquidity cannot close position', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperExit(args(database, {
      priceProvider: async () => ({
        fetchedAt: fixedNow.toISOString(),
        prices: {}
      })
    })),
    /Invalid exit execution price/
  );

  await assert.rejects(
    executeDelayedPaperExit(args(database, {
      priceProvider: async () => quote(2, 10)
    })),
    /Insufficient exit liquidity/
  );

  assert.equal(
    database.prepare("SELECT status FROM paper_positions WHERE id='pos-1'").get().status,
    'OPEN'
  );
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM paper_trades').get().n, 0);

  database.close();
});

test('existing positions can close while new paper entries are paused', async () => {
  const database = setup();

  assert.equal(readState(database, 'paperRunning'), false);

  const result = await executeDelayedPaperExit(args(database));

  assert.equal(result.side, 'SELL');
  assert.equal(
    database.prepare("SELECT status FROM paper_positions WHERE id='pos-1'").get().status,
    'CLOSED'
  );

  database.close();
});

test('duplicate exit attempt is rejected while first exit is waiting', async () => {
  const database = setup();

  let release;
  const waiting = new Promise(resolve => {
    release = resolve;
  });

  const first = executeDelayedPaperExit(args(database, {
    sleepImpl: () => waiting
  }));

  await new Promise(resolve => setImmediate(resolve));

  await assert.rejects(
    executeDelayedPaperExit(args(database)),
    /Exit already pending/
  );

  release();
  const result = await first;

  assert.equal(result.side, 'SELL');
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM paper_trades').get().n, 1);

  database.close();
});

test('invalid delay outside configured 5–30 seconds is rejected', async () => {
  const database = setup();

  await assert.rejects(
    executeDelayedPaperExit(args(database, {
      delayProvider: () => 4000
    })),
    /Invalid simulated exit delay/
  );

  assert.equal(
    database.prepare("SELECT status FROM paper_positions WHERE id='pos-1'").get().status,
    'OPEN'
  );

  database.close();
});
