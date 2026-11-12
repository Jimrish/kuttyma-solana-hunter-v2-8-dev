import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CONFIG } from './config.js';

const dbPath = path.resolve(CONFIG.database.file);
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS system_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallets (
  address TEXT PRIMARY KEY,
  source TEXT,
  discovered_at TEXT NOT NULL,
  last_checked_at TEXT,
  closed_trades INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  win_rate_pct REAL,
  net_pnl_usd REAL,
  profit_factor REAL,
  max_drawdown_pct REAL,
  verified_history INTEGER NOT NULL DEFAULT 0,
  qualified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DISCOVERED',
  metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS wallet_trades (
  id TEXT PRIMARY KEY,
  wallet_address TEXT NOT NULL,
  token_address TEXT NOT NULL,
  side TEXT NOT NULL,
  entry_price REAL,
  exit_price REAL,
  quantity REAL,
  realized_pnl_usd REAL,
  fees_usd REAL,
  opened_at TEXT,
  closed_at TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(wallet_address) REFERENCES wallets(address)
);

CREATE TABLE IF NOT EXISTS signals (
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

CREATE INDEX IF NOT EXISTS idx_signals_detected
ON signals(detected_at);

CREATE INDEX IF NOT EXISTS idx_signals_token
ON signals(token_address);

CREATE TABLE IF NOT EXISTS signal_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_id INTEGER NOT NULL,
  checkpoint_minutes INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  price_usd REAL NOT NULL,
  change_pct REAL,
  pool_address TEXT,
  status TEXT NOT NULL DEFAULT 'ACCEPTED',
  UNIQUE(signal_id, checkpoint_minutes),
  FOREIGN KEY(signal_id) REFERENCES signals(id)
);

CREATE TABLE IF NOT EXISTS paper_positions (
  id TEXT PRIMARY KEY,
  token_address TEXT NOT NULL,
  symbol TEXT,
  entry_price REAL NOT NULL,
  quantity REAL NOT NULL,
  cost_basis_usd REAL NOT NULL,
  opened_at TEXT NOT NULL,
  last_price REAL,
  highest_price REAL,
  status TEXT NOT NULL DEFAULT 'OPEN'
);

CREATE TABLE IF NOT EXISTS paper_trades (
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
  closed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paper_trades_closed
ON paper_trades(closed_at);

CREATE TABLE IF NOT EXISTS wallet_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_address TEXT NOT NULL,
  evaluated_at TEXT NOT NULL,
  closed_trades INTEGER NOT NULL,
  win_rate_pct REAL,
  net_pnl_usd REAL,
  profit_factor REAL,
  max_drawdown_pct REAL,
  verified INTEGER NOT NULL DEFAULT 0,
  qualified INTEGER NOT NULL DEFAULT 0,
  rejection_reason TEXT,
  FOREIGN KEY(wallet_address) REFERENCES wallets(address)
);
`);


// Additive pool identity migration. Preserve existing positions.
{
  const columns = db.prepare('PRAGMA table_info(paper_positions)').all();

  if (!columns.some(column => column.name === 'pool_address')) {
    db.exec('ALTER TABLE paper_positions ADD COLUMN pool_address TEXT');
  }

  const executionTable = db.prepare(`
    SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name = 'paper_signal_executions'
  `).get();

  if (executionTable) {
    db.prepare(`
      UPDATE paper_positions
      SET pool_address = (
        SELECT s.pool_address
        FROM paper_signal_executions e
        JOIN signals s ON s.id = e.signal_id
        WHERE e.position_id = paper_positions.id
      )
      WHERE pool_address IS NULL
        AND EXISTS (
          SELECT 1
          FROM paper_signal_executions e
          JOIN signals s ON s.id = e.signal_id
          WHERE e.position_id = paper_positions.id
            AND s.pool_address IS NOT NULL
            AND s.pool_address != ''
        )
    `).run();
  }
}

// Additive strategy migration. Existing records remain LEGACY.
for (const table of ['signals', 'paper_positions', 'paper_trades']) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(column => column.name === 'strategy')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN strategy TEXT NOT NULL DEFAULT 'LEGACY'`);
  }
}

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_signals_strategy_detected
    ON signals(strategy, detected_at);
  CREATE INDEX IF NOT EXISTS idx_paper_positions_strategy_status
    ON paper_positions(strategy, status);
  CREATE INDEX IF NOT EXISTS idx_paper_trades_strategy_closed
    ON paper_trades(strategy, closed_at);
`);

const initialState = {
  tradingMode: 'PAPER',
  liveTradingEnabled: false,
  transactionSigningEnabled: false,
  paperBalanceUsd: CONFIG.trading.startingBalanceUsd,
  realizedPnlUsd: 0,
  dailyRealizedPnlUsd: 0,
  paperRunning: false
};

const insertState = db.prepare(`
  INSERT OR IGNORE INTO system_state (key, value)
  VALUES (?, ?)
`);

const initialize = db.transaction(() => {
  for (const [key, value] of Object.entries(initialState)) {
    insertState.run(key, JSON.stringify(value));
  }
});

initialize();

export function getSystemState() {
  const rows = db.prepare('SELECT key, value FROM system_state').all();
  return Object.fromEntries(rows.map(row => [
    row.key,
    JSON.parse(row.value)
  ]));
}

export function setSystemState(key, value) {
  db.prepare(`
    INSERT INTO system_state (key, value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = CURRENT_TIMESTAMP
  `).run(key, JSON.stringify(value));
}

export function getDatabaseSummary() {
  const tables = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).all();

  return {
    database: dbPath,
    tables: tables.map(row => row.name),
    state: getSystemState()
  };
}
