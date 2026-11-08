import assert from 'node:assert/strict';
import bs58 from 'bs58';
import fs from 'node:fs';
import { JUPITER_V6_PROGRAM_ID } from './jupiter-v6-decoder.js';
import Database from 'better-sqlite3';
import {
  analyzeAndStoreTransaction,
  validateLatestRunPointer
} from './transaction-analysis-service.js';

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE transaction_analysis (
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
  classification TEXT,
  latest_run_id INTEGER,
  analyzer_version TEXT,
  decoder_version TEXT,
  UNIQUE(wallet_address, signature)
);

CREATE TABLE transaction_analysis_runs (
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
  FOREIGN KEY(analysis_id) REFERENCES transaction_analysis(id)
    ON DELETE CASCADE
);

CREATE TABLE transaction_analysis_run_evidence (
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
  FOREIGN KEY(analysis_run_id) REFERENCES transaction_analysis_runs(id)
    ON DELETE CASCADE
);

CREATE TABLE transaction_evidence (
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
  FOREIGN KEY(analysis_id) REFERENCES transaction_analysis(id)
);
`);

const wallet = '11111111111111111111111111111111';

const tx = {
  transaction: {
    signatures: ['5'.repeat(88)],
    message: {
      accountKeys: [
        { pubkey: wallet, signer: true },
        { pubkey: '11111111111111111111111111111112' }
      ],
      instructions: []
    }
  },
  meta: {
    err: null,
    fee: 5000,
    preBalances: [1000000000, 0],
    postBalances: [999995000, 0],
    preTokenBalances: [],
    postTokenBalances: []
  },
  slot: 12345,
  blockTime: 1700000000
};

const first = analyzeAndStoreTransaction({
  tx,
  walletAddress: wallet,
  database: db
});

assert.equal(first.newlyInserted, true);
assert.equal(first.verifiedTrade, false);
assert.equal(first.historicalCoverageVerified, false);
assert.equal(first.qualified, false);
console.log('PASS: Transaction analyzed and stored unverified');

const second = analyzeAndStoreTransaction({
  tx,
  walletAddress: wallet,
  database: db
});

assert.equal(second.newlyInserted, false);
assert.equal(first.analysisId, second.analysisId);
console.log('PASS: Duplicate transaction does not create another record');

const analysisCount = db.prepare(
  'SELECT COUNT(*) AS n FROM transaction_analysis'
).get().n;

assert.equal(analysisCount, 1);
console.log('PASS: Exactly one analysis record');

const runCount = db.prepare(
  'SELECT COUNT(*) AS n FROM transaction_analysis_runs'
).get().n;

assert.equal(runCount, 2);
assert.equal(second.runNumber, 2);
assert.notEqual(first.runId, second.runId);
console.log('PASS: Duplicate transaction creates a separate analysis run');

const evidenceCount = db.prepare(
  `SELECT COUNT(*) AS n
   FROM transaction_analysis_run_evidence
   WHERE analysis_run_id = ?`
).get(first.runId).n;

assert.equal(evidenceCount, 2);
console.log('PASS: First run evidence remains preserved');

const latest = db.prepare(
  'SELECT latest_run_id FROM transaction_analysis WHERE id = ?'
).get(first.analysisId);

assert.equal(latest.latest_run_id, second.runId);
console.log('PASS: Parent points to latest analysis run');

const stored = db.prepare(
  'SELECT verified_trade, historical_coverage_verified FROM transaction_analysis'
).get();

assert.equal(stored.verified_trade, 0);
assert.equal(stored.historical_coverage_verified, 0);
console.log('PASS: Verification safeguards remain closed');

assert.throws(() => analyzeAndStoreTransaction({
  tx: {},
  walletAddress: wallet,
  database: db
}));

console.log('PASS: Invalid transaction signature rejected');


// Test a two-sided Jupiter route candidate using the established discriminator.
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wsol = 'So11111111111111111111111111111111111111112';

function tokenBalance(mint, amount, accountIndex) {
  const decimals = mint === usdc ? 6 : 9;
  const raw = BigInt(amount) * (10n ** BigInt(decimals));

  return {
    accountIndex,
    owner: wallet,
    mint,
    uiTokenAmount: {
      amount: raw.toString(),
      uiAmountString: String(amount),
      decimals
    }
  };
}

const jupiterTx = {
  transaction: {
    signatures: [
      '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6'
    ],
    message: {
      accountKeys: [
        wallet,
        'ComputeBudget111111111111111111111111111111',
        '11111111111111111111111111111112'
      ],
      instructions: [{
        programId: JUPITER_V6_PROGRAM_ID,
        accounts: [0, 1, 2],
        data: bs58.encode(Buffer.from('e517cb977ae3ad2a', 'hex'))
      }]
    }
  },
  meta: {
    err: null,
    fee: 5000,
    preBalances: [1000000000, 0, 0],
    postBalances: [999995000, 0, 0],
    preTokenBalances: [
      tokenBalance(usdc, 100, 1)
    ],
    postTokenBalances: [
      tokenBalance(usdc, 90, 1),
      tokenBalance(wsol, 10, 2)
    ]
  },
  slot: 12346,
  blockTime: 1700000001
};

const jupiterResult = analyzeAndStoreTransaction({
  tx: jupiterTx,
  walletAddress: wallet,
  database: db
});

assert.equal(
  jupiterResult.classification,
  'CORROBORATED_CANDIDATE_UNVERIFIED'
);
assert.equal(jupiterResult.verifiedTrade, false);
assert.equal(jupiterResult.analyzer.status, 'SWAP_CANDIDATE');
assert.equal(jupiterResult.jupiter.status, 'JUPITER_SWAP_CANDIDATE');
console.log('PASS: General and Jupiter analyzers corroborate an unverified candidate');

const movements = db.prepare(`
  SELECT mint, amount_raw, direction
  FROM transaction_analysis_run_evidence
  WHERE analysis_run_id = ?
    AND evidence_type = 'JUPITER_TOKEN_MOVEMENT'
`).all(jupiterResult.runId);

assert.equal(movements.length, 2);

const spent = movements.find(x => x.direction === 'SPENT');
const received = movements.find(x => x.direction === 'RECEIVED');

assert.equal(spent.mint, usdc);
assert.equal(spent.amount_raw, '-10000000');
assert.equal(received.mint, wsol);
assert.equal(received.amount_raw, '10000000000');
console.log('PASS: Exact raw USDC and WSOL movements stored');

const jupiterStored = db.prepare(`
  SELECT verified_trade, historical_coverage_verified
  FROM transaction_analysis WHERE id = ?
`).get(jupiterResult.analysisId);

assert.equal(jupiterStored.verified_trade, 0);
assert.equal(jupiterStored.historical_coverage_verified, 0);
console.log('PASS: Jupiter candidate cannot become verified automatically');

// Real WSOL lifecycle must be persisted as structured run evidence.
const realWsolFixture = JSON.parse(
  fs.readFileSync(
    new URL('../data/jupiter-real-balance-fixture.json', import.meta.url),
    'utf8'
  )
);

const realWsolWallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';

const realWsolResult = analyzeAndStoreTransaction({
  tx: realWsolFixture,
  walletAddress: realWsolWallet,
  database: db
});

assert.equal(realWsolResult.jupiter.candidate, true);
assert.equal(realWsolResult.jupiter.verifiedTrade, false);
assert.ok(realWsolResult.jupiter.wsolLifecycle);

const lifecycleEvidence = db.prepare(`
  SELECT mint, decimals, amount_raw, direction, account_index,
         program_id, instruction_index, evidence_json
  FROM transaction_analysis_run_evidence
  WHERE analysis_run_id = ?
    AND evidence_type = 'JUPITER_WSOL_LIFECYCLE'
`).get(realWsolResult.runId);

assert.ok(lifecycleEvidence);
assert.equal(lifecycleEvidence.mint, wsol);
assert.equal(lifecycleEvidence.decimals, 9);
assert.equal(lifecycleEvidence.amount_raw, '55399083');
assert.equal(lifecycleEvidence.direction, 'RECEIVED');
assert.equal(lifecycleEvidence.instruction_index, 3);
assert.equal(
  lifecycleEvidence.program_id,
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
);

const storedLifecycle = JSON.parse(lifecycleEvidence.evidence_json);
assert.equal(
  storedLifecycle.account,
  'Bb2EEQgtkk5D51viSqjsD3e5nhkwVPzfwLnxDPP4sWdx'
);
assert.equal(storedLifecycle.inputTransfer.amountRaw, '5000000');
assert.equal(storedLifecycle.outputTransfer.amountRaw, '55399083');
assert.equal(storedLifecycle.closeAccount.destination, realWsolWallet);

const lifecycleRun = db.prepare(`
  SELECT decoder_version, verified_trade
  FROM transaction_analysis_runs
  WHERE id = ?
`).get(realWsolResult.runId);

assert.equal(lifecycleRun.decoder_version, 'jupiter-v6-decoder-v2');
assert.equal(lifecycleRun.verified_trade, 0);

console.log('PASS: Real WSOL lifecycle evidence persisted in SQLite');
console.log('PASS: Lifecycle raw amounts and instruction metadata preserved');
console.log('PASS: Decoder version updated; verification remains closed');


assert.equal(
  validateLatestRunPointer(db, jupiterResult.analysisId, jupiterResult.runId),
  true
);

assert.throws(
  () => validateLatestRunPointer(
    db,
    jupiterResult.analysisId,
    first.runId
  ),
  /does not belong to its parent/
);

console.log('PASS: Latest-run pointer ownership is validated');



// General analyzer detects token movements, but Jupiter finds no instruction.
const analyzerOnlyTx = structuredClone(tx);
analyzerOnlyTx.transaction.message.accountKeys.push(
  '11111111111111111111111111111113'
);
analyzerOnlyTx.meta.preBalances.push(0);
analyzerOnlyTx.meta.postBalances.push(0);
analyzerOnlyTx.meta.preTokenBalances = [
  tokenBalance(usdc, 100, 1)
];
analyzerOnlyTx.meta.postTokenBalances = [
  tokenBalance(usdc, 90, 1),
  tokenBalance(wsol, 10, 2)
];

const analyzerOnly = analyzeAndStoreTransaction({
  tx: analyzerOnlyTx,
  walletAddress: wallet,
  database: db
});

assert.equal(analyzerOnly.analyzer.status, 'SWAP_CANDIDATE');
assert.equal(analyzerOnly.jupiter.status, 'NO_JUPITER_INSTRUCTION');
assert.equal(analyzerOnly.classification, 'ANALYZER_ONLY_REVIEW');
assert.equal(analyzerOnly.verifiedTrade, false);
console.log('PASS: Conflicting evidence classified for manual review');


// Failed transaction must be preserved as its own analysis run.
const failedTx = structuredClone(tx);
failedTx.transaction.signatures[0] = bs58.encode(Buffer.alloc(64, 2));
failedTx.meta.err = { InstructionError: [0, 'Custom'] };

const failedResult = analyzeAndStoreTransaction({
  tx: failedTx,
  walletAddress: wallet,
  database: db
});

assert.equal(failedResult.analyzer.status, 'FAILED');
assert.equal(failedResult.verifiedTrade, false);
assert.equal(failedResult.newRun, true);

const failedRun = db.prepare(`
  SELECT run_status, analyzer_status, verified_trade,
         historical_coverage_verified
  FROM transaction_analysis_runs WHERE id = ?
`).get(failedResult.runId);

assert.equal(failedRun.run_status, 'COMPLETED');
assert.equal(failedRun.analyzer_status, 'FAILED');
assert.equal(failedRun.verified_trade, 0);
assert.equal(failedRun.historical_coverage_verified, 0);
console.log('PASS: Failed transaction preserved as an unverified analysis run');

// Incomplete transaction metadata must also be preserved.
const incompleteTx = structuredClone(tx);
incompleteTx.transaction.signatures[0] = bs58.encode(Buffer.alloc(64, 3));
delete incompleteTx.meta.preBalances;

const incompleteResult = analyzeAndStoreTransaction({
  tx: incompleteTx,
  walletAddress: wallet,
  database: db
});

assert.equal(incompleteResult.analyzer.status, 'INCOMPLETE');
assert.equal(incompleteResult.verifiedTrade, false);
assert.equal(incompleteResult.newRun, true);

const incompleteRun = db.prepare(`
  SELECT run_status, analyzer_status, verified_trade,
         historical_coverage_verified
  FROM transaction_analysis_runs WHERE id = ?
`).get(incompleteResult.runId);

assert.equal(incompleteRun.run_status, 'COMPLETED');
assert.equal(incompleteRun.analyzer_status, 'INCOMPLETE');
assert.equal(incompleteRun.verified_trade, 0);
assert.equal(incompleteRun.historical_coverage_verified, 0);
console.log('PASS: Incomplete transaction preserved as an unverified analysis run');

// Both attempts must have distinct parent records and run records.
assert.notEqual(failedResult.analysisId, incompleteResult.analysisId);
assert.notEqual(failedResult.runId, incompleteResult.runId);

console.log('PASS: Failed and incomplete attempts have separate run records');


// Atomic rollback test: force evidence insertion to fail.
const beforeRollback = {
  parents: db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis').get().n,
  runs: db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_runs').get().n,
  evidence: db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_run_evidence').get().n
};

const rollbackTx = structuredClone(tx);
rollbackTx.transaction.signatures[0] = bs58.encode(Buffer.alloc(64, 4));

db.exec(`
  CREATE TRIGGER force_evidence_failure
  BEFORE INSERT ON transaction_analysis_run_evidence
  BEGIN
    SELECT RAISE(ABORT, 'forced evidence failure');
  END;
`);

try {
  assert.throws(
    () => analyzeAndStoreTransaction({
      tx: rollbackTx,
      walletAddress: wallet,
      database: db
    }),
    /forced evidence failure/
  );
} finally {
  db.exec('DROP TRIGGER IF EXISTS force_evidence_failure');
}

assert.equal(
  db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis').get().n,
  beforeRollback.parents
);
assert.equal(
  db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_runs').get().n,
  beforeRollback.runs
);
assert.equal(
  db.prepare('SELECT COUNT(*) AS n FROM transaction_analysis_run_evidence').get().n,
  beforeRollback.evidence
);

console.log('PASS: Failed evidence insertion rolls back all database writes');

db.close();

console.log('\nTransaction analysis service tests passed.');
