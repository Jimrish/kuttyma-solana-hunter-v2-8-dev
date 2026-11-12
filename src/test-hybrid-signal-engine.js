import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  processHybridCandidates,
  evaluateMarketCandidate,
} from './hybrid-signal-engine.js';

const NOW = new Date('2026-11-08T07:00:00.000Z');
const TOKEN = '11111111111111111111111111111111';
const WALLET = '22222222222222222222222222222222';

function createDb() {
  const db = new Database(':memory:');

  db.exec(`
    CREATE TABLE wallets (
      address TEXT PRIMARY KEY,
      closed_trades INTEGER NOT NULL DEFAULT 0,
      win_rate_pct REAL,
      qualified INTEGER NOT NULL DEFAULT 0,
      verified_history INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE wallet_trades (
      id TEXT PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      token_address TEXT NOT NULL,
      side TEXT NOT NULL,
      entry_price REAL,
      quantity REAL,
      opened_at TEXT,
      verified INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_address TEXT NOT NULL,
      symbol TEXT,
      source TEXT,
      detected_at TEXT NOT NULL,
      entry_reference_price REAL NOT NULL,
      rank_score REAL,
      experimental_score REAL,
      sustained_momentum_score REAL,
      score_coverage REAL,
      liquidity_usd REAL,
      pool_address TEXT,
      validation_status TEXT NOT NULL DEFAULT 'PENDING',
      strategy TEXT NOT NULL DEFAULT 'LEGACY'
    );
  `);

  return db;
}

function candidate(overrides = {}) {
  return {
    tokenAddress: TOKEN,
    symbol: 'TEST',
    priceUsd: 1,
    liquidityUsd: 50000,
    volume24hUsd: 30000,
    buys24h: 150,
    sells24h: 100,
    priceChange24hPct: 12,
    pairCreatedAt: NOW.getTime() - 60 * 60000,
    pairAddress: 'TEST_POOL',
    ...overrides,
  };
}

function addQualifiedWallet(db, overrides = {}) {
  db.prepare(`
    INSERT INTO wallets (
      address, closed_trades, win_rate_pct, qualified, verified_history
    ) VALUES (?, ?, ?, ?, ?)
  `).run(
    WALLET,
    overrides.closedTrades ?? 120,
    overrides.winRate ?? 85,
    overrides.qualified ?? 1,
    overrides.verifiedHistory ?? 1
  );

  db.prepare(`
    INSERT INTO wallet_trades (
      id, wallet_address, token_address, side,
      entry_price, quantity, opened_at, verified
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'trade-1',
    WALLET,
    TOKEN,
    overrides.side ?? 'BUY',
    1,
    100,
    NOW.toISOString(),
    overrides.tradeVerified ?? 1
  );
}

test('rejects candidates below liquidity threshold', () => {
  const result = evaluateMarketCandidate(
    candidate({ liquidityUsd: 1000 }),
    undefined,
    NOW.getTime()
  );

  assert.equal(result.approved, false);
  assert.equal(result.reason, 'INSUFFICIENT_LIQUIDITY');
});

test('market-qualified candidate waits without verified wallets', () => {
  const db = createDb();

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate()],
    now: NOW,
  });

  assert.equal(results[0].status, 'WAITING_FOR_VERIFIED_WALLET');

  const row = db.prepare('SELECT * FROM signals').get();
  assert.equal(row.validation_status, 'WAITING_FOR_VERIFIED_WALLET');

  db.close();
});

test('approves only with qualifying verified wallet BUY evidence', () => {
  const db = createDb();
  addQualifiedWallet(db);

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate()],
    now: NOW,
  });

  assert.equal(results[0].status, 'PAPER_APPROVED');
  assert.equal(results[0].smartMoney.verifiedWalletCount, 1);

  db.close();
});

test('unverified wallet history cannot approve a signal', () => {
  const db = createDb();
  addQualifiedWallet(db, { verifiedHistory: 0 });

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate()],
    now: NOW,
  });

  assert.equal(results[0].status, 'WAITING_FOR_VERIFIED_WALLET');

  db.close();
});

test('unverified trade cannot approve a signal', () => {
  const db = createDb();
  addQualifiedWallet(db, { tradeVerified: 0 });

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate()],
    now: NOW,
  });

  assert.equal(results[0].status, 'WAITING_FOR_VERIFIED_WALLET');

  db.close();
});

test('SELL evidence cannot approve a signal', () => {
  const db = createDb();
  addQualifiedWallet(db, { side: 'SELL' });

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate()],
    now: NOW,
  });

  assert.equal(results[0].status, 'WAITING_FOR_VERIFIED_WALLET');

  db.close();
});

test('does not insert duplicate signals within 30 minutes', () => {
  const db = createDb();

  const args = {
    database: db,
    candidates: [candidate()],
    now: NOW,
  };

  const first = processHybridCandidates(args);
  const second = processHybridCandidates(args);

  assert.equal(first[0].status, 'WAITING_FOR_VERIFIED_WALLET');
  assert.equal(first[1].status, 'MOMENTUM_APPROVED');
  assert.equal(second[0].status, 'DUPLICATE');
  assert.equal(second[1].status, 'DUPLICATE');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM signals').get().count,
    2
  );

  db.close();
});

test('rejects invalid token addresses without inserting signals', () => {
  const db = createDb();

  const results = processHybridCandidates({
    database: db,
    candidates: [candidate({ tokenAddress: 'invalid' })],
    now: NOW,
  });

  assert.equal(results[0].status, 'REJECTED');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM signals').get().count,
    0
  );

  db.close();
});
