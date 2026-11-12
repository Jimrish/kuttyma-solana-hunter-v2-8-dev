import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import {
  initializeSmartMoneyDatabase
} from '../database.js';

import {
  recordDecodedSwapCandidate
} from '../verified-swap-adapter.js';

import {
  PUMPSWAP_PROGRAM_ID,
  inspectPumpSwapV1
} from '../pumpswap-decoder.js';

import {
  wallet,
  signature,
  makeTx
} from './test-pumpswap-decoder.js';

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

test('PumpSwap BUY candidate is stored as PENDING', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);
    assert.equal(result.status, 'PENDING');

    const row = db.prepare(`
      SELECT verification_status, evidence_json
      FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    assert.equal(row.verification_status, 'PENDING');

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.verifiedTrade, false);
    assert.equal(evidence.rawMovements.spent.amountRaw, '32484');
    assert.equal(evidence.rawMovements.received.amountRaw, '26415873');

    const decoded = inspectPumpSwapV1(makeTx(), wallet);

    assert.equal(evidence.walletSide, decoded.walletSide);
    assert.equal(evidence.assetMint, decoded.assetMint);
    assert.equal(evidence.baseMint, decoded.baseMint);
    assert.equal(evidence.quoteMint, decoded.quoteMint);
    assert.equal(evidence.pool, decoded.pool);
    assert.deepEqual(
      evidence.poolQuoteDistributions,
      decoded.poolQuoteDistributions
    );

    assert.equal(evidence.verifiedTrade, false);
    assert.equal(evidence.automaticQualification, false);

    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM verified_swaps').get().n,
      0
    );
  } finally {
    db.close();
  }
});

test('PumpSwap candidate duplicate does not create another transaction', () => {
  const db = setup();

  try {
    const args = {
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    };

    assert.equal(recordDecodedSwapCandidate(args).recorded, true);
    assert.equal(recordDecodedSwapCandidate(args).recorded, true);

    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM wallet_transactions').get().n,
      1
    );
  } finally {
    db.close();
  }
});
