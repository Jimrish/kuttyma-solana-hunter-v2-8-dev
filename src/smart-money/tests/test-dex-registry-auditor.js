import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  initializeSmartMoneyDatabase
} from '../database.js';

import {
  auditDexRegistry
} from '../dex-registry-auditor.js';

const db = initializeSmartMoneyDatabase(
  new Database(':memory:')
);

const registry = [
  {
    name: 'Test DEX',
    programId: '11111111111111111111111111111111',
    role: 'DEX',
    source: 'https://example.com/protocol'
  },
  {
    name: 'Missing Program',
    programId: 'Vote111111111111111111111111111111111111111',
    role: 'DEX',
    source: 'https://example.com/missing'
  },
  {
    name: 'Invalid Program',
    programId: 'invalid-address',
    role: 'DEX',
    source: 'https://example.com/invalid'
  }
];

try {
  let rpcCalls = 0;

  const report = await auditDexRegistry({
    database: db,
    registry,
    inspectProgram: async programId => {
      rpcCalls++;

      if (programId === registry[0].programId) {
        return {
          rpcStatus: 'CHECKED',
          accountExists: true,
          executable: true,
          owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
          recognizedLoader: true
        };
      }

      return {
        rpcStatus: 'ACCOUNT_NOT_FOUND',
        accountExists: false,
        executable: false,
        recognizedLoader: false
      };
    }
  });

  assert.equal(report.checked, 3);
  assert.equal(report.pending, 1);
  assert.equal(report.rejected, 2);
  assert.equal(report.verified, 0);
  assert.equal(report.automaticActivation, false);

  assert.equal(rpcCalls, 2);

  const rows = db.prepare(`
    SELECT program_id, verification_status, executable
    FROM dex_programs
    ORDER BY program_id
  `).all();

  assert.equal(rows.length, 3);

  const valid = rows.find(
    row => row.program_id === registry[0].programId
  );

  assert.equal(valid.verification_status, 'PENDING');
  assert.equal(valid.executable, 1);

  const invalid = rows.find(
    row => row.program_id === registry[2].programId
  );

  assert.equal(invalid.verification_status, 'REJECTED');

  const evidence = JSON.parse(
    db.prepare(`
      SELECT evidence_json FROM dex_programs
      WHERE program_id = ?
    `).get(registry[0].programId).evidence_json
  );

  assert.equal(
    evidence.protocolIdentity,
    'NOT_INDEPENDENTLY_CONFIRMED'
  );

  // A fresh definitive rejection must invalidate stale VERIFIED status.
  db.prepare(`
    UPDATE dex_programs
    SET verification_status = 'VERIFIED',
        verified_at = CURRENT_TIMESTAMP
    WHERE program_id = ?
  `).run(registry[0].programId);

  await auditDexRegistry({
    database: db,
    registry,
    inspectProgram: async programId => ({
      rpcStatus: 'ACCOUNT_NOT_FOUND',
      accountExists: false,
      executable: false,
      recognizedLoader: false
    })
  });

  let stale = db.prepare(`
    SELECT verification_status, verified_at
    FROM dex_programs WHERE program_id = ?
  `).get(registry[0].programId);

  assert.equal(stale.verification_status, 'REJECTED');
  assert.equal(stale.verified_at, null);

  // A temporary RPC failure must invalidate old verification to PENDING.
  db.prepare(`
    UPDATE dex_programs
    SET verification_status = 'VERIFIED',
        verified_at = CURRENT_TIMESTAMP
    WHERE program_id = ?
  `).run(registry[0].programId);

  await auditDexRegistry({
    database: db,
    registry,
    inspectProgram: async programId => {
      if (programId === registry[0].programId) {
        throw new Error('Temporary RPC outage');
      }

      return {
        rpcStatus: 'CHECKED',
        accountExists: true,
        executable: true,
        owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
        recognizedLoader: true
      };
    }
  });

  stale = db.prepare(`
    SELECT verification_status, verified_at
    FROM dex_programs WHERE program_id = ?
  `).get(registry[0].programId);

  assert.equal(stale.verification_status, 'PENDING');
  assert.equal(stale.verified_at, null);

  console.log('PASS: Fresh rejection invalidates stale VERIFIED status');
  console.log('PASS: RPC failure invalidates stale VERIFIED status');

  // Repeated audits must update rather than duplicate records.
  await auditDexRegistry({
    database: db,
    registry,
    inspectProgram: async () => ({
      rpcStatus: 'CHECKED',
      accountExists: true,
      executable: true,
      owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
      recognizedLoader: true
    })
  });

  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM dex_programs').get().n,
    3
  );

  console.log('PASS: Valid executable program remains pending');
  console.log('PASS: Missing program rejected');
  console.log('PASS: Invalid address rejected without RPC');
  console.log('PASS: Protocol identity is not assumed');
  console.log('PASS: Evidence persisted');
  console.log('PASS: Repeated audit does not duplicate records');
  console.log('PASS: No automatic DEX activation');

  console.log('\nAll Smart Money DEX auditor tests passed.');
} finally {
  db.close();
}
