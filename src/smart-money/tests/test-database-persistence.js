import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSmartMoneyDatabase } from '../database.js';

const directory = mkdtempSync(join(tmpdir(), 'smart-money-'));
const file = join(directory, 'smart-money.sqlite');

try {
  let db = openSmartMoneyDatabase(file);

  db.prepare(`
    INSERT INTO wallet_candidates(address)
    VALUES (?)
  `).run('TestWallet123');

  db.close();

  db = openSmartMoneyDatabase(file);

  const candidate = db.prepare(`
    SELECT address, status
    FROM wallet_candidates
    WHERE address = ?
  `).get('TestWallet123');

  assert.equal(candidate.address, 'TestWallet123');
  assert.equal(candidate.status, 'DISCOVERED');

  const version = db.prepare(`
    SELECT value FROM smart_money_meta
    WHERE key = 'schema_version'
  `).get();

  assert.equal(version.value, '1');

  db.close();

  console.log('PASS: Persistent database created');
  console.log('PASS: Data survives closing and reopening');
  console.log('PASS: Schema version retained');
} finally {
  rmSync(directory, { recursive: true, force: true });
}

console.log('All Smart Money persistence tests passed.');
