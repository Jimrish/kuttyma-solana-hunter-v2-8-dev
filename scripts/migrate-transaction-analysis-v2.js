import Database from 'better-sqlite3';
import path from 'node:path';
import { CONFIG } from '../src/config.js';

const dbPath = path.resolve(CONFIG.database.file);
const db = new Database(dbPath);

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`)
    .all()
    .some(row => row.name === column);
}

try {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const migrate = db.transaction(() => {
    // Add latest-result metadata without replacing existing records.
    const parentColumns = [
      ['classification', 'TEXT'],
      ['latest_run_id', 'INTEGER'],
      ['analyzer_version', 'TEXT'],
      ['decoder_version', 'TEXT']
    ];

    for (const [name, type] of parentColumns) {
      if (!hasColumn('transaction_analysis', name)) {
        db.exec(
          `ALTER TABLE transaction_analysis ADD COLUMN ${name} ${type}`
        );
      }
    }

    // Preserve every analysis attempt, including incomplete and failed results.
    db.exec(`
      CREATE TABLE IF NOT EXISTS transaction_analysis_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        analysis_id INTEGER NOT NULL,
        run_number INTEGER NOT NULL,
        run_status TEXT NOT NULL DEFAULT 'COMPLETED',
        classification TEXT NOT NULL DEFAULT 'NO_CANDIDATE',
        analyzer_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
        jupiter_status TEXT NOT NULL DEFAULT 'NOT_ANALYZED',
        candidate_type TEXT,
        confidence TEXT NOT NULL DEFAULT 'NONE',
        rejection_reason TEXT,
        error_message TEXT,
        analyzer_version TEXT NOT NULL,
        decoder_version TEXT NOT NULL,
        verified_trade INTEGER NOT NULL DEFAULT 0,
        historical_coverage_verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(analysis_id, run_number),
        FOREIGN KEY(analysis_id)
          REFERENCES transaction_analysis(id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_analysis_runs_parent
      ON transaction_analysis_runs(analysis_id, run_number);

      CREATE INDEX IF NOT EXISTS idx_analysis_runs_classification
      ON transaction_analysis_runs(classification);
    `);

    // New run-specific evidence table. The original evidence table is retained.
    db.exec(`
      CREATE TABLE IF NOT EXISTS transaction_analysis_run_evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        analysis_run_id INTEGER NOT NULL,
        evidence_type TEXT NOT NULL,
        mint TEXT,
        decimals INTEGER,
        amount_raw TEXT,
        direction TEXT,
        account_index INTEGER,
        account_index_before INTEGER,
        account_index_after INTEGER,
        program_id TEXT,
        instruction_index INTEGER,
        evidence_json TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(analysis_run_id)
          REFERENCES transaction_analysis_runs(id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_run_evidence_run
      ON transaction_analysis_run_evidence(analysis_run_id);
    `);
  });

  migrate();

  console.log('Transaction-analysis V2 migration completed.');

  for (const table of [
    'transaction_analysis',
    'transaction_evidence',
    'transaction_analysis_runs',
    'transaction_analysis_run_evidence'
  ]) {
    const exists = db.prepare(`
      SELECT COUNT(*) AS n
      FROM sqlite_master
      WHERE type = 'table' AND name = ?
    `).get(table).n;

    console.log(table, exists === 1 ? 'OK' : 'MISSING');
  }

  console.log(
    'Analysis records:',
    db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis').get().n
  );
  console.log(
    'Analysis runs:',
    db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_runs').get().n
  );
  console.log(
    'Run evidence:',
    db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_run_evidence').get().n
  );
  console.log(
    'Integrity:',
    db.pragma('integrity_check', { simple: true })
  );
} catch (error) {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
