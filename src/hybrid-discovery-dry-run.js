import Database from 'better-sqlite3';

import { discoverSolanaCandidates } from './solana-market-discovery.js';
import { processHybridCandidates } from './hybrid-signal-engine.js';

const db = new Database(':memory:');

try {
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
      validation_status TEXT NOT NULL DEFAULT 'PENDING'
    );
  `);

  console.log('Starting read-only market discovery...');

  const discovery = await discoverSolanaCandidates({ limit: 60 });

  console.log('\n========== DISCOVERY ==========');
  console.log('Discovered:', discovery.discoveredTokenCount);
  console.log('Priced:', discovery.pricedTokenCount);
  console.log('Skipped:', discovery.skippedTokenCount);

  const results = processHybridCandidates({
    database: db,
    candidates: discovery.candidates,
    now: new Date()
  });

  const counts = {};
  for (const result of results) {
    counts[result.status] = (counts[result.status] || 0) + 1;
  }

  console.log('\n========== HYBRID RESULTS ==========');
  console.log(counts);

  console.log('\n========== CANDIDATE DECISIONS ==========');

  for (const result of results) {
    const candidate = discovery.candidates.find(
      item => item.tokenAddress === result.tokenAddress
    );

    console.log({
      symbol: candidate?.symbol,
      status: result.status,
      marketReason: result.market?.reason || null,
      marketScore: result.market?.score ?? null,
      verifiedWallets:
        result.smartMoney?.verifiedWalletCount ?? 0,
      smartMoneyReason: result.smartMoney?.reason || null
    });
  }

  console.log('\n========== DATABASE AUDIT ==========');
  console.log(
    'Signals inserted:',
    db.prepare('SELECT COUNT(*) AS n FROM signals').get().n
  );

  console.log(
    'Paper-approved signals:',
    db.prepare(
      "SELECT COUNT(*) AS n FROM signals WHERE validation_status = 'PAPER_APPROVED'"
    ).get().n
  );

  console.log('\nDRY RUN COMPLETE');
  console.log('Production database: NOT TOUCHED');
  console.log('Paper trading: NOT STARTED');
  console.log('Live execution: DISABLED');

} catch (error) {
  console.error('HYBRID DRY RUN FAILED:', error);
  process.exitCode = 1;
} finally {
  db.close();
}
