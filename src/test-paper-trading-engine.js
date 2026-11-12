import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { CONFIG } from './config.js';
import {
  openPaperPosition,
  closePaperPosition
} from './paper-trading-engine.js';
import {
  checkPaperEntryRisk,
  evaluatePaperExit
} from './paper-risk-manager.js';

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
    INSERT INTO signals (id,token_address,validation_status,strategy)
    VALUES (1,'TEST_TOKEN','PAPER_APPROVED','SMART_MONEY')
  `).run();

  return database;
}

function read(database, key) {
  return JSON.parse(database.prepare(
    'SELECT value FROM system_state WHERE key = ?'
  ).get(key).value);
}

const fixedNow = '2026-11-08T10:00:00.000Z';

test('approved signal executes BUY and records correct balance', () => {
  const database = setup();

  const result = openPaperPosition({
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    symbol: 'TEST',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  });

  assert.equal(result.side, 'BUY');
  assert.ok(result.entryPrice > 1);
  assert.ok(result.feesUsd > 0);
  assert.ok(read(database, 'paperBalanceUsd') < 1000);
  assert.equal(database.prepare(
    "SELECT COUNT(*) AS n FROM paper_positions WHERE status='OPEN'"
  ).get().n, 1);

  database.close();
});

test('pending signal cannot execute BUY', () => {
  const database = setup();

  database.prepare(
    "UPDATE signals SET validation_status='PENDING' WHERE id=1"
  ).run();

  assert.throws(() => openPaperPosition({
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  }), /not explicitly approved/);

  assert.equal(read(database, 'paperBalanceUsd'), 1000);
  database.close();
});

test('duplicate signal cannot open a second position', () => {
  const database = setup();

  const args = {
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  };

  openPaperPosition(args);

  assert.throws(() => openPaperPosition(args), /already executed/);

  assert.equal(database.prepare(
    "SELECT COUNT(*) AS n FROM paper_positions WHERE status='OPEN'"
  ).get().n, 1);

  database.close();
});

test('BUY then SELL records fees, proceeds and realized P&L', () => {
  const database = setup();

  const buy = openPaperPosition({
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  });

  const sell = closePaperPosition({
    database,
    positionId: buy.positionId,
    marketPrice: 1.30,
    config: CONFIG,
    reason: 'TAKE_PROFIT',
    now: '2026-11-08T10:05:00.000Z'
  });

  assert.equal(sell.side, 'SELL');
  assert.ok(sell.feesUsd > buy.feesUsd);
  assert.ok(sell.pnlUsd > 0);
  assert.ok(sell.proceedsUsd > 0);
  assert.ok(read(database, 'realizedPnlUsd') > 0);

  assert.equal(database.prepare(
    'SELECT COUNT(*) AS n FROM paper_trades'
  ).get().n, 1);

  assert.equal(database.prepare(
    "SELECT status FROM paper_positions WHERE id=?"
  ).get(buy.positionId).status, 'CLOSED');

  database.close();
});

test('closed position cannot be sold twice', () => {
  const database = setup();

  const buy = openPaperPosition({
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  });

  closePaperPosition({
    database,
    positionId: buy.positionId,
    marketPrice: 1.1,
    config: CONFIG,
    now: '2026-11-08T10:05:00.000Z'
  });

  assert.throws(() => closePaperPosition({
    database,
    positionId: buy.positionId,
    marketPrice: 1.1,
    config: CONFIG
  }), /not found/);

  assert.equal(database.prepare(
    'SELECT COUNT(*) AS n FROM paper_trades'
  ).get().n, 1);

  database.close();
});

test('stop loss and take profit are detected', () => {
  const position = {
    status: 'OPEN',
    entry_price: 1,
    opened_at: fixedNow
  };

  assert.equal(evaluatePaperExit({
    position,
    marketPrice: 0.84,
    config: CONFIG,
    now: new Date(fixedNow)
  }).reason, 'STOP_LOSS');

  assert.equal(evaluatePaperExit({
    position,
    marketPrice: 1.21,
    config: CONFIG,
    now: new Date(fixedNow)
  }).reason, 'TAKE_PROFIT');
});

test('maximum holding time triggers exit', () => {
  const result = evaluatePaperExit({
    position: {
      status: 'OPEN',
      entry_price: 1,
      opened_at: fixedNow
    },
    marketPrice: 1,
    config: CONFIG,
    now: new Date('2026-11-08T10:16:00.000Z')
  });

  assert.equal(result.reason, 'MAX_HOLD_TIME');
});

test('daily loss limit blocks new entries', () => {
  const database = setup();
  const today = new Date(fixedNow).toISOString().slice(0, 10);

  database.prepare(`
    INSERT INTO system_state (key,value)
    VALUES ('dailyRealizedPnlDate',?)
  `).run(JSON.stringify(today));

  database.prepare(`
    UPDATE system_state SET value='-100'
    WHERE key='dailyRealizedPnlUsd'
  `).run();

  assert.throws(() => checkPaperEntryRisk({
    database,
    config: CONFIG,
    now: new Date(fixedNow)
  }), /Daily paper loss limit/);

  database.close();
});

test('new day resets previous daily P&L', () => {
  const database = setup();

  database.prepare(`
    INSERT INTO system_state (key,value)
    VALUES ('dailyRealizedPnlDate','"2026-11-07"')
  `).run();

  database.prepare(`
    UPDATE system_state SET value='-90'
    WHERE key='dailyRealizedPnlUsd'
  `).run();

  const result = checkPaperEntryRisk({
    database,
    config: CONFIG,
    now: new Date(fixedNow)
  });

  assert.equal(result.dailyRealizedPnlUsd, 0);
  assert.equal(read(database, 'dailyRealizedPnlUsd'), 0);

  database.close();
});

test('closing remains possible when paper entries are paused', () => {
  const database = setup();

  const buy = openPaperPosition({
    database,
    signalId: 1,
    tokenAddress: 'TEST_TOKEN',
    marketPrice: 1,
    config: CONFIG,
    now: fixedNow
  });

  database.prepare(`
    UPDATE system_state SET value='false'
    WHERE key='paperRunning'
  `).run();

  const sell = closePaperPosition({
    database,
    positionId: buy.positionId,
    marketPrice: 1.1,
    config: CONFIG,
    now: '2026-11-08T10:05:00.000Z'
  });

  assert.equal(sell.side, 'SELL');
  database.close();
});
