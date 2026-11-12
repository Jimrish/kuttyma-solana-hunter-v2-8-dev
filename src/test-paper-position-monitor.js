import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { CONFIG } from './config.js';
import { monitorPaperPositions } from './paper-position-monitor.js';

const fixedNow = new Date('2026-11-08T10:05:00.000Z');
const openedAt = '2026-11-08T10:00:00.000Z';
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
      position_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT,
      closed_at TEXT
    );
  `);

  const initial = {
    tradingMode: 'PAPER',
    liveTradingEnabled: false,
    transactionSigningEnabled: false,
    paperRunning: false,
    paperBalanceUsd: 949.85,
    realizedPnlUsd: 0,
    dailyRealizedPnlUsd: 0
  };

  const insertState = database.prepare(
    'INSERT INTO system_state (key,value) VALUES (?,?)'
  );

  for (const [key, value] of Object.entries(initial)) {
    insertState.run(key, JSON.stringify(value));
  }

  database.prepare(`
    INSERT INTO paper_positions (
      id, token_address, symbol, entry_price, quantity,
      cost_basis_usd, opened_at, last_price, highest_price, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')
  `).run('pos-1', token, 'TEST', 1, 50, 50.15, openedAt, 1, 1);

  database.prepare(`
    INSERT INTO paper_signal_executions
    (signal_id, position_id, status, created_at)
    VALUES (1, 'pos-1', 'OPEN', ?)
  `).run(openedAt);

  return database;
}

function readState(database, key) {
  return JSON.parse(
    database.prepare('SELECT value FROM system_state WHERE key = ?')
      .get(key).value
  );
}

function mockPrices(price, fetchedAt = fixedNow.toISOString()) {
  return async () => ({
    fetchedAt,
    prices: {
      [token]: {
        tokenAddress: token,
        symbol: 'TEST',
        priceUsd: price,
        liquidityUsd: 100000,
        source: 'TEST'
      }
    }
  });
}

test('fresh quote updates last price and highest price', async () => {
  const database = setup();

  const result = await monitorPaperPositions({
    database,
    config: CONFIG,
    priceProvider: mockPrices(1.02),
    now: fixedNow
  });

  const position = database.prepare(
    'SELECT * FROM paper_positions WHERE id = ?'
  ).get('pos-1');

  assert.equal(result.checked, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.closed, 0);
  assert.equal(position.last_price, 1.02);
  assert.equal(position.highest_price, 1.02);
  assert.equal(position.status, 'OPEN');

  database.close();
});

test('stale quote is rejected without updating the position', async () => {
  const database = setup();
  const staleTime = '2026-11-08T10:02:00.000Z';

  const result = await monitorPaperPositions({
    database,
    config: CONFIG,
    priceProvider: mockPrices(1.30, staleTime),
    now: fixedNow
  });

  const position = database.prepare(
    'SELECT * FROM paper_positions WHERE id = ?'
  ).get('pos-1');

  assert.equal(result.updated, 0);
  assert.equal(result.closed, 0);
  assert.equal(result.errors[0].stage, 'PRICE_FRESHNESS');
  assert.equal(position.last_price, 1);
  assert.equal(position.status, 'OPEN');

  database.close();
});

test('missing token price leaves position open', async () => {
  const database = setup();

  const result = await monitorPaperPositions({
    database,
    config: CONFIG,
    priceProvider: async () => ({
      fetchedAt: fixedNow.toISOString(),
      prices: {}
    }),
    now: fixedNow
  });

  const position = database.prepare(
    'SELECT status FROM paper_positions WHERE id = ?'
  ).get('pos-1');

  assert.deepEqual(result.missingPrices, [token]);
  assert.equal(result.updated, 0);
  assert.equal(result.closed, 0);
  assert.equal(position.status, 'OPEN');

  database.close();
});

test('take-profit condition closes position with simulated SELL', async () => {
  const database = setup();

  const result = await monitorPaperPositions({
    database,
    config: CONFIG,
    priceProvider: mockPrices(1.25),
    now: fixedNow,
    delayProvider: () => 5000,
    sleepImpl: async () => {},
    nowProvider: () => fixedNow
  });

  const position = database.prepare(
    'SELECT status FROM paper_positions WHERE id = ?'
  ).get('pos-1');

  const trade = database.prepare(
    'SELECT * FROM paper_trades'
  ).get();

  assert.equal(result.closed, 1);
  assert.equal(position.status, 'CLOSED');
  assert.ok(trade);
  assert.equal(trade.reason, 'TAKE_PROFIT');
  assert.ok(trade.proceeds_usd > 0);
  assert.equal(readState(database, 'tradingMode'), 'PAPER');
  assert.equal(readState(database, 'liveTradingEnabled'), false);
  assert.equal(readState(database, 'transactionSigningEnabled'), false);

  database.close();
});

test('future-dated quote is rejected', async () => {
  const database = setup();

  const result = await monitorPaperPositions({
    database,
    config: CONFIG,
    priceProvider: mockPrices(1.30, '2026-11-08T10:06:00.000Z'),
    now: fixedNow
  });

  assert.equal(result.updated, 0);
  assert.equal(result.closed, 0);
  assert.equal(result.errors[0].stage, 'PRICE_FRESHNESS');

  database.close();
});
