import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { initializeSmartMoneyDatabase } from '../database.js';
import { auditWalletHistory } from '../wallet-history-auditor.js';
import { PUMPSWAP_PROGRAM_ID } from '../pumpswap-decoder.js';
import {
  wallet,
  signature,
  makeTx
} from './test-pumpswap-decoder.js';

test('wallet audit records PumpSwap candidate without verifying history', async () => {
  const db = initializeSmartMoneyDatabase(new Database(':memory:'));

  try {
    db.prepare(`
      INSERT INTO wallet_candidates (address, status)
      VALUES (?, 'DISCOVERED')
    `).run(wallet);

    db.prepare(`
      INSERT INTO dex_programs
      (program_id, name, role, reference_url, verification_status, executable)
      VALUES (?, 'PumpSwap Test', 'DEX', 'test', 'PENDING', 0)
    `).run(PUMPSWAP_PROGRAM_ID);

    const report = await auditWalletHistory({
      database: db,
      walletAddress: wallet,
      pageSize: 10,
      maxPages: 1,
      maxTransactions: 10,
      decodeSwapCandidates: true,

      fetchSignatures: async () => [{
        signature,
        slot: 100,
        blockTime: 1000,
        status: 'SUCCESS'
      }],

      fetchTransaction: async () => makeTx()
    });

    const row = db.prepare(`
      SELECT verification_status, classification, evidence_json
      FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    assert.ok(row);
    assert.equal(row.verification_status, 'PENDING');
    assert.equal(row.classification, 'SWAP_CANDIDATE_PENDING');

    const evidence = JSON.parse(row.evidence_json);
    assert.equal(evidence.swapCandidate.verifiedTrade, false);
    assert.equal(evidence.swapCandidate.rawMovements.spent.amountRaw, '32484');
    assert.equal(evidence.swapCandidate.rawMovements.received.amountRaw, '26415873');

    assert.equal(report.status, 'INCOMPLETE');
    assert.equal(report.historyCoverageComplete, false);
    assert.equal(report.swapCandidatesRecorded, 1);

    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM verified_swaps').get().n,
      0
    );

    console.log('Integration checks passed.');
  } finally {
    db.close();
  }
});
