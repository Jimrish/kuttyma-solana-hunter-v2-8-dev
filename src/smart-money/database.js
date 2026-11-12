import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
export const SMART_MONEY_SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS smart_money_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL CHECK (
    status IN ('RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED')
  ),
  source_scope TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT,
  coverage_json TEXT,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS dex_programs (
  program_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  reference_url TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REJECTED')),
  account_owner TEXT,
  executable INTEGER NOT NULL DEFAULT 0
    CHECK (executable IN (0, 1)),
  verified_at TEXT,
  evidence_json TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallet_candidates (
  address TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'DISCOVERED'
    CHECK (status IN (
      'DISCOVERED', 'PENDING_AUDIT', 'AUDITING',
      'QUALIFIED', 'REJECTED'
    )),
  first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  discovery_count INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS wallet_candidate_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_address TEXT NOT NULL,
  discovery_run_id INTEGER NOT NULL,
  source_type TEXT NOT NULL,
  source_reference TEXT NOT NULL,
  observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  metadata_json TEXT,
  UNIQUE(wallet_address, discovery_run_id, source_type, source_reference),
  FOREIGN KEY(wallet_address) REFERENCES wallet_candidates(address),
  FOREIGN KEY(discovery_run_id) REFERENCES discovery_runs(id)
);

CREATE TABLE IF NOT EXISTS wallet_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_address TEXT NOT NULL,
  discovery_run_id INTEGER,
  coverage_scope TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN (
      'PENDING', 'IN_PROGRESS', 'INCOMPLETE',
      'VERIFIED', 'REJECTED'
    )),
  history_start TEXT,
  history_end TEXT,
  addresses_checked INTEGER NOT NULL DEFAULT 0,
  signatures_discovered INTEGER NOT NULL DEFAULT 0,
  transactions_retrieved INTEGER NOT NULL DEFAULT 0,
  transactions_analyzed INTEGER NOT NULL DEFAULT 0,
  coverage_complete INTEGER NOT NULL DEFAULT 0
    CHECK (coverage_complete IN (0, 1)),
  price_coverage_complete INTEGER NOT NULL DEFAULT 0
    CHECK (price_coverage_complete IN (0, 1)),
  report_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(wallet_address) REFERENCES wallet_candidates(address),
  FOREIGN KEY(discovery_run_id) REFERENCES discovery_runs(id)
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  signature TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  slot INTEGER,
  block_time INTEGER,
  transaction_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (transaction_status IN (
      'PENDING', 'RETRIEVED', 'FAILED', 'ERROR'
    )),
  classification TEXT,
  verification_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (verification_status IN (
      'PENDING', 'VERIFIED', 'REJECTED'
    )),
  evidence_json TEXT,
  analyzed_at TEXT,
  PRIMARY KEY(signature, wallet_address),
  FOREIGN KEY(wallet_address) REFERENCES wallet_candidates(address)
);

CREATE TABLE IF NOT EXISTS verified_swaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signature TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  dex_program_id TEXT NOT NULL,
  token_mint TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  token_quantity REAL NOT NULL CHECK (token_quantity > 0),
  quote_mint TEXT NOT NULL,
  quote_quantity REAL NOT NULL CHECK (quote_quantity > 0),
  network_fee_lamports INTEGER,
  swap_fee_usd REAL NOT NULL DEFAULT 0 CHECK (swap_fee_usd >= 0),
  price_usd REAL,
  price_source TEXT,
  price_timestamp TEXT,
  verification_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (verification_status IN (
      'PENDING', 'VERIFIED', 'REJECTED'
    )),
  evidence_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(signature, wallet_address)
    REFERENCES wallet_transactions(signature, wallet_address),
  FOREIGN KEY(dex_program_id) REFERENCES dex_programs(program_id)
);

CREATE TABLE IF NOT EXISTS reconstructed_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet_address TEXT NOT NULL,
  token_mint TEXT NOT NULL,
  exit_signature TEXT NOT NULL,
  entry_signatures_json TEXT NOT NULL,
  quantity REAL NOT NULL CHECK (quantity > 0),
  entry_price_usd REAL NOT NULL,
  exit_price_usd REAL NOT NULL,
  cost_basis_usd REAL NOT NULL,
  proceeds_usd REAL NOT NULL,
  fees_usd REAL NOT NULL,
  pnl_usd REAL NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (verification_status IN (
      'PENDING', 'VERIFIED', 'REJECTED'
    )),
  audit_id INTEGER NOT NULL,
  evidence_json TEXT,
  UNIQUE(wallet_address, token_mint, exit_signature),
  FOREIGN KEY(wallet_address) REFERENCES wallet_candidates(address),
  FOREIGN KEY(audit_id) REFERENCES wallet_audits(id)
);

CREATE TABLE IF NOT EXISTS wallet_qualifications (
  wallet_address TEXT PRIMARY KEY,
  audit_id INTEGER NOT NULL,
  verified_closed_trades INTEGER NOT NULL DEFAULT 0,
  sample_size INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  win_rate_pct REAL,
  net_pnl_usd REAL,
  profit_factor REAL,
  max_drawdown_pct REAL,
  qualified INTEGER NOT NULL DEFAULT 0
    CHECK (qualified IN (0, 1)),
  ranking_score REAL,
  rejection_reason TEXT,
  evaluated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(wallet_address) REFERENCES wallet_candidates(address),
  FOREIGN KEY(audit_id) REFERENCES wallet_audits(id)
);

CREATE INDEX IF NOT EXISTS idx_candidates_status
  ON wallet_candidates(status);

CREATE INDEX IF NOT EXISTS idx_candidate_sources_run
  ON wallet_candidate_sources(discovery_run_id);

CREATE INDEX IF NOT EXISTS idx_wallet_audits_address
  ON wallet_audits(wallet_address, created_at);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_status
  ON wallet_transactions(wallet_address, verification_status);

CREATE INDEX IF NOT EXISTS idx_verified_swaps_wallet
  ON verified_swaps(wallet_address, token_mint, created_at);

CREATE INDEX IF NOT EXISTS idx_reconstructed_trades_wallet
  ON reconstructed_trades(wallet_address, closed_at);

CREATE INDEX IF NOT EXISTS idx_qualifications_rank
  ON wallet_qualifications(qualified, ranking_score DESC);
`;

export function initializeSmartMoneyDatabase(database) {
  if (
    !database ||
    typeof database.exec !== 'function' ||
    typeof database.prepare !== 'function'
  ) {
    throw new Error('Valid SQLite database connection required');
  }

  database.pragma('foreign_keys = ON');
  database.pragma('busy_timeout = 5000');
  database.exec(SCHEMA);

  database.prepare(`
    INSERT INTO smart_money_meta (key, value)
    VALUES ('schema_version', ?)
    ON CONFLICT(key) DO NOTHING
  `).run(String(SMART_MONEY_SCHEMA_VERSION));

  return database;
}

export function openSmartMoneyDatabase(
  filePath = './data/smart-money.sqlite'
) {
  const absolutePath = resolve(filePath);

  mkdirSync(dirname(absolutePath), { recursive: true });

  const database = new Database(absolutePath);

  try {
    initializeSmartMoneyDatabase(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
