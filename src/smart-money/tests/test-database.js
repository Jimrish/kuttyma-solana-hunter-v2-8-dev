import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  initializeSmartMoneyDatabase,
  SMART_MONEY_SCHEMA_VERSION
} from '../database.js';

const db = new Database(':memory:');

try {
  initializeSmartMoneyDatabase(db);

  const tables = db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
    ORDER BY name
  `).all().map(row => row.name);

  for (const name of [
    'smart_money_meta',
    'discovery_runs',
    'dex_programs',
    'wallet_candidates',
    'wallet_candidate_sources',
    'wallet_audits',
    'wallet_transactions',
    'verified_swaps',
    'reconstructed_trades',
    'wallet_qualifications'
  ]) {
    assert.ok(tables.includes(name), `Missing table: ${name}`);
  }

  const version = db.prepare(`
    SELECT value FROM smart_money_meta
    WHERE key = 'schema_version'
  `).get();

  assert.equal(version.value, String(SMART_MONEY_SCHEMA_VERSION));

  const run = db.prepare(`
    INSERT INTO discovery_runs (status, source_scope)
    VALUES ('RUNNING', 'TEST_ONLY')
  `);

  const runId = Number(run.run().lastInsertRowid);

  db.prepare(`
    INSERT INTO wallet_candidates (address)
    VALUES ('TEST_WALLET')
  `).run();

  db.prepare(`
    INSERT INTO wallet_candidate_sources (
      wallet_address, discovery_run_id,
      source_type, source_reference
    ) VALUES (?, ?, ?, ?)
  `).run('TEST_WALLET', runId, 'TEST', 'fixture');

  const candidate = db.prepare(`
    SELECT address, status FROM wallet_candidates
    WHERE address = ?
  `).get('TEST_WALLET');

  assert.equal(candidate.status, 'DISCOVERED');

  assert.throws(() => {
    db.prepare(`
      INSERT INTO wallet_candidate_sources (
        wallet_address, discovery_run_id,
        source_type, source_reference
      ) VALUES (?, ?, ?, ?)
    `).run('UNKNOWN_WALLET', runId, 'TEST', 'invalid');
  }, /FOREIGN KEY constraint failed/);

  assert.throws(() => {
    db.prepare(`
      INSERT INTO dex_programs (
        program_id, name, role, reference_url,
        verification_status
      ) VALUES (?, ?, ?, ?, ?)
    `).run('TEST_PROGRAM', 'Test', 'DEX', 'test', 'ONCHAIN_VERIFIED');
  }, /CHECK constraint failed/);

  // Reinitialization must be safe and preserve the schema version.
  initializeSmartMoneyDatabase(db);

  assert.equal(
    db.prepare(`
      SELECT value FROM smart_money_meta
      WHERE key = 'schema_version'
    `).get().value,
    String(SMART_MONEY_SCHEMA_VERSION)
  );

  console.log('PASS: All Smart Money tables created');
  console.log('PASS: Schema version recorded');
  console.log('PASS: Candidate and discovery relationships enforced');
  console.log('PASS: Invalid foreign keys rejected');
  console.log('PASS: Unrecognized DEX verification status rejected');
  console.log('PASS: Schema initialization is repeatable');
  console.log('\nAll Smart Money database tests passed.');
} finally {
  db.close();
}
