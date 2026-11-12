import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import bs58 from 'bs58';

import {
  initializeSmartMoneyDatabase
} from '../database.js';

import {
  recordDecodedSwapCandidate
} from '../verified-swap-adapter.js';

import {
  JUPITER_V6_PROGRAM_ID
} from '../../jupiter-v6-decoder.js';

const wallet = '11111111111111111111111111111111';

const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sol = 'So11111111111111111111111111111111111111112';

function makeTx({
  err = null,
  signer = true,
  inner = false,
  fee = 5000,
  feePayer = wallet
} = {}) {
  const instruction = {
    programId: JUPITER_V6_PROGRAM_ID,
    accounts: [0],
    data: bs58.encode(
      Buffer.from('e517cb977ae3ad2a', 'hex')
    )
  };

  const balance = (mint, amount, index) => ({
    accountIndex: index,
    owner: wallet,
    mint,
    uiTokenAmount: {
      amount: String(amount),
      decimals: 6,
      uiAmountString: String(amount / 1_000_000)
    }
  });

  return {
    transaction: {
      signatures: [signature],
      message: {
        header: {
          numRequiredSignatures: signer
            ? (feePayer === wallet ? 1 : 2)
            : 0,
          numReadonlySignedAccounts: 0,
          numReadonlyUnsignedAccounts: 2
        },
        accountKeys: [
          feePayer,
          wallet,
          'ComputeBudget111111111111111111111111111111'
        ],
        instructions: inner ? [] : [instruction]
      }
    },
    meta: {
      err,
      ...(fee === undefined ? {} : { fee }),
      preTokenBalances: [
        balance(usdc, 100_000_000, 1)
      ],
      postTokenBalances: [
        balance(usdc, 90_000_000, 1),
        balance(sol, 10_000_000, 2)
      ],
      innerInstructions: inner
        ? [{ index: 0, instructions: [instruction] }]
        : []
    }
  };
}

function setup() {
  const db = new Database(':memory:');
  initializeSmartMoneyDatabase(db);

  db.prepare(`
    INSERT INTO dex_programs (
      program_id, name, role, reference_url,
      verification_status, executable
    )
    VALUES (?, 'Jupiter Test', 'ROUTER', 'test', 'PENDING', 0)
  `).run(JUPITER_V6_PROGRAM_ID);

  return db;
}

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

test('Jupiter candidate is persisted as PENDING with exact raw amounts', () => {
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
      SELECT verification_status, classification, evidence_json
      FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    assert.equal(row.verification_status, 'PENDING');
    assert.equal(row.classification, 'SWAP_CANDIDATE_PENDING');

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.verifiedTrade, false);
    assert.equal(evidence.automaticQualification, false);
    assert.equal(evidence.rawMovements.spent[0].changeRaw, '-10000000');
    assert.equal(evidence.rawMovements.received[0].changeRaw, '10000000');

    assert.equal(count(db, 'verified_swaps'), 0);
  } finally {
    db.close();
  }
});

test('duplicate signature does not create duplicate transactions', () => {
  const db = setup();

  try {
    const args = {
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    };

    assert.equal(recordDecodedSwapCandidate(args).recorded, true);
    assert.equal(recordDecodedSwapCandidate(args).recorded, true);

    assert.equal(count(db, 'wallet_transactions'), 1);
    assert.equal(count(db, 'wallet_candidates'), 1);
  } finally {
    db.close();
  }
});

test('missing DEX audit record does not create a wallet candidate', () => {
  const db = new Database(':memory:');
  initializeSmartMoneyDatabase(db);

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    });

    assert.equal(result.recorded, false);
    assert.equal(count(db, 'wallet_candidates'), 0);
    assert.equal(count(db, 'wallet_transactions'), 0);
  } finally {
    db.close();
  }
});

test('rejected DEX program is refused', () => {
  const db = new Database(':memory:');
  initializeSmartMoneyDatabase(db);

  db.prepare(`
    INSERT INTO dex_programs (
      program_id, name, role, reference_url,
      verification_status
    )
    VALUES (?, 'Jupiter Test', 'ROUTER', 'test', 'REJECTED')
  `).run(JUPITER_V6_PROGRAM_ID);

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx(),
      walletAddress: wallet
    });

    assert.equal(result.recorded, false);
    assert.equal(result.status, 'REJECTED');
    assert.equal(count(db, 'wallet_candidates'), 0);
  } finally {
    db.close();
  }
});

test('missing wallet signer evidence is refused', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({ signer: false }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, false);
    assert.equal(count(db, 'wallet_transactions'), 0);
  } finally {
    db.close();
  }
});

test('failed transaction is refused', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({
        err: { InstructionError: [0, 'Custom'] }
      }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, false);
    assert.equal(count(db, 'wallet_transactions'), 0);
  } finally {
    db.close();
  }
});

for (const status of ['VERIFIED', 'REJECTED']) {
  test(`existing ${status} transaction is never overwritten`, () => {
    const db = setup();

    try {
      db.prepare(`
        INSERT INTO wallet_candidates (address)
        VALUES (?)
      `).run(wallet);

      const original = JSON.stringify({
        originalRecord: true
      });

      db.prepare(`
        INSERT INTO wallet_transactions (
          signature, wallet_address,
          transaction_status, verification_status,
          evidence_json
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
      assert.equal(count(db, 'verified_swaps'), 0);
    } finally {
      db.close();
    }
  });
}

test('inner Jupiter route candidate is supported', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({ inner: true }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);
    assert.equal(result.status, 'PENDING');
  } finally {
    db.close();
  }
});

test('records network fee when audited wallet is the fee payer', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({ fee: 5000 }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);

    const row = db.prepare(`
      SELECT evidence_json FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.feePayerAddress, wallet);
    assert.equal(evidence.networkFeeLamportsRaw, '5000');
    assert.equal(evidence.walletPaidNetworkFee, true);
    assert.equal(evidence.networkFeeEvidenceStatus, 'AVAILABLE');
    assert.equal(evidence.verifiedTrade, false);
  } finally {
    db.close();
  }
});

test('does not charge audited wallet when another account paid the fee', () => {
  const db = setup();
  const otherPayer = '11111111111111111111111111111112';

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({
        fee: 7000,
        feePayer: otherPayer
      }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);

    const row = db.prepare(`
      SELECT evidence_json FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.feePayerAddress, otherPayer);
    assert.equal(evidence.networkFeeLamportsRaw, '7000');
    assert.equal(evidence.walletPaidNetworkFee, false);
    assert.equal(evidence.networkFeeEvidenceStatus, 'AVAILABLE');
  } finally {
    db.close();
  }
});

test('marks missing network fee as unavailable, not zero', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({ fee: null }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);

    const row = db.prepare(`
      SELECT evidence_json FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.feePayerAddress, wallet);
    assert.equal(evidence.networkFeeLamportsRaw, null);
    assert.equal(evidence.walletPaidNetworkFee, true);
    assert.equal(evidence.networkFeeEvidenceStatus, 'UNAVAILABLE');
  } finally {
    db.close();
  }
});

test('rejects malformed network fee evidence without treating it as zero', () => {
  const db = setup();

  try {
    const result = recordDecodedSwapCandidate({
      database: db,
      transaction: makeTx({ fee: -5000 }),
      walletAddress: wallet
    });

    assert.equal(result.recorded, true);

    const row = db.prepare(`
      SELECT evidence_json FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, wallet);

    const evidence = JSON.parse(row.evidence_json).swapCandidate;

    assert.equal(evidence.networkFeeLamportsRaw, null);
    assert.equal(evidence.networkFeeEvidenceStatus, 'UNAVAILABLE');
  } finally {
    db.close();
  }
});
