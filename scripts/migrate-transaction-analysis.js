import Database from 'better-sqlite3';
import path from 'node:path';
import { CONFIG } from '../src/config.js';

const dbPath = path.resolve(CONFIG.database.file);
const db = new Database(dbPath);

try {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS transaction_analysis (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wallet_address TEXT NOT NULL,
        signature TEXT NOT NULL,
        slot INTEGER,
        block_time INTEGER,
        analyzer_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
        jupiter_status TEXT NOT NULL DEFAULT 'NOT_ANALYZED',
        candidate_type TEXT,
        confidence TEXT NOT NULL DEFAULT 'NONE',
        verified_trade INTEGER NOT NULL DEFAULT 0,
        historical_coverage_verified INTEGER NOT NULL DEFAULT 0,
        analysis_version TEXT NOT NULL DEFAULT '1',
        rejection_reason TEXT,
        analyzed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(wallet_address, signature)
      );

      CREATE INDEX IF NOT EXISTS idx_transaction_analysis_wallet
      ON transaction_analysis(wallet_address, analyzed_at);

      CREATE INDEX IF NOT EXISTS idx_transaction_analysis_status
      ON transaction_analysis(analyzer_status, jupiter_status);

      CREATE TABLE IF NOT EXISTS transaction_evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        analysis_id INTEGER NOT NULL,
        evidence_type TEXT NOT NULL,
        mint TEXT,
        decimals INTEGER,
        amount_raw TEXT,
        direction TEXT,
        account_index INTEGER,
        program_id TEXT,
        instruction_index INTEGER,
        evidence_json TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(analysis_id)
          REFERENCES transaction_analysis(id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_transaction_evidence_analysis
      ON transaction_evidence(analysis_id);
    `);
  });

  migrate();

  console.log('Transaction-analysis migration completed.');

  for (const table of [
    'transaction_analysis',
    'transaction_evidence'
  ]) {
    console.log(
      table,
      db.prepare(
        'SELECT COUNT(*) AS count FROM sqlite_master WHERE type = ? AND name = ?'
      ).get('table', table).count === 1 ? 'CREATED/EXISTS' : 'MISSING'
    );
  }

  console.log(
    'Analysis records:',
    db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis').get().n
  );
  console.log(
    'Evidence records:',
    db.prepare('SELECT COUNT(*) AS n FROM transaction_evidence').get().n
  );
} catch (error) {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
