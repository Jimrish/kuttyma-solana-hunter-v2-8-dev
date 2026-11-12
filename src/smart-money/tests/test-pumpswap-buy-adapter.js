import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import {
  initializeSmartMoneyDatabase
} from '../database.js';

import {
  recordDecodedSwapCandidate
} from '../verified-swap-adapter.js';

import { PUMPSWAP_PROGRAM_ID } from '../pumpswap-decoder.js';

import {
  wallet,
  signature,
  makeTx
} from './pumpswap-buy-fixture.js';

function setup() {
  const db = new Database(':memory:');
  initializeSmartMoneyDatabase(db);

  db.prepare(`
    INSERT INTO dex_programs (
      program_id, name, role, reference_url,
      verification_status, executable
    )
    VALUES (?, 'PumpSwap Test', 'DEX', 'test', 'PENDING', 0)
  `).run(PUMPSWAP_PROGRAM_ID);

  return db;
}

test('PumpSwap buy_exact_quote_in persists only as a pending candidate', () => {
  const db = setup();

  try {
    const args = {
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    };

    const result = recordDecodedSwapCandidate(args);

    assert.equal(result.recorded, true);
    assert.equal(result.status, 'PENDING');

    const row = db.prepare(`
      SELECT verification_status, classification, evidence_json
      FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    assert.equal(row.verification_status, 'PENDING');
    assert.equal(row.classification, 'SWAP_CANDIDATE_PENDING');

    const candidate = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(candidate.verifiedTrade, false);
    assert.equal(candidate.automaticQualification, false);
    assert.equal(candidate.rawMovements.spent.amountRaw, '10000');
    assert.equal(candidate.rawMovements.received.amountRaw, '1200');

    // Fee distributions must survive adapter persistence.
    assert.equal(candidate.quoteFeeDistributions.length, 2);

    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM verified_swaps').get().n,
      0
    );

    // Reprocessing must not create a duplicate.
    assert.equal(recordDecodedSwapCandidate(args).recorded, true);

    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM wallet_transactions').get().n,
      1
    );
  } finally {
    db.close();
  }
});

for (const status of ['VERIFIED', 'REJECTED']) {
  test(`PumpSwap BUY cannot overwrite existing ${status} transaction`, () => {
    const db = setup();

    try {
      db.prepare(`
        INSERT INTO wallet_candidates (address) VALUES (?)
      `).run(wallet);

      const original = JSON.stringify({ originalRecord: true });

      db.prepare(`
        INSERT INTO wallet_transactions (
          signature, wallet_address, transaction_status,
          verification_status, evidence_json
        )
        VALUES (?, ?, 'RETRIEVED', ?, ?)
      `).run(signature, wallet, status, original);

      const result = recordDecodedSwapCandidate({
        database: db,
        transaction: makeTx(),
        walletAddress: wallet
      });

      assert.equal(result.recorded, false);
      assert.equal(result.status, status);

      const row = db.prepare(`
        SELECT verification_status, evidence_json
        FROM wallet_transactions
        WHERE signature = ? AND wallet_address = ?
      `).get(signature, wallet);

      assert.equal(row.verification_status, status);
      assert.equal(row.evidence_json, original);
      assert.equal(
        db.prepare('SELECT COUNT(*) AS n FROM verified_swaps').get().n,
        0
      );
    } finally {
      db.close();
    }
  });
}
