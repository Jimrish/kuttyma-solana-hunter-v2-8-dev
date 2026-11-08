import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runWalletAnalysis } from './wallet-analysis-runner.js';

const walletAddress = '11111111111111111111111111111111';

function createDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE transaction_analysis (
      id INTEGER PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      signature TEXT NOT NULL,
      UNIQUE(wallet_address, signature)
    );
  `);
  return db;
}

function makeRecord(signature, status = 'RETRIEVED') {
  return {
    signature,
    status,
    transaction: {
      transaction: { signatures: [signature] }
    }
  };
}

function makeCollection(records, complete = true) {
  return {
    walletAddress,
    signaturesDiscovered: records.length,
    collectionComplete: complete,
    historicalCoverageVerified: false,
    qualifiedForWalletRanking: false,
    transactions: { records }
  };
}

test('analyses retrieved transactions', async () => {
  const db = createDb();
  let calls = 0;

  try {
    const report = await runWalletAnalysis({
      walletAddress,
      database: db,
      collector: async () => makeCollection([
        makeRecord('5'.repeat(88)),
        makeRecord('6'.repeat(88))
      ]),
      analyzer: () => { calls++; }
    });

    assert.equal(calls, 2);
    assert.equal(report.analyzed, 2);
    assert.equal(report.failed, 0);
    assert.equal(report.historicalCoverageVerified, false);
    assert.equal(report.qualifiedForWalletRanking, false);
    assert.equal(report.tradingExecuted, false);
  } finally {
    db.close();
  }
});

test('skips signatures already analysed', async () => {
  const db = createDb();

  try {
    db.prepare(`
      INSERT INTO transaction_analysis (wallet_address, signature)
      VALUES (?, ?)
    `).run(walletAddress, '5'.repeat(88));

    let calls = 0;

    const report = await runWalletAnalysis({
      walletAddress,
      database: db,
      collector: async () => makeCollection([
        makeRecord('5'.repeat(88))
      ]),
      analyzer: () => { calls++; }
    });

    assert.equal(calls, 0);
    assert.equal(report.skippedExisting, 1);
    assert.equal(report.analyzed, 0);
  } finally {
    db.close();
  }
});

test('continues after analysis errors and detects duplicates', async () => {
  const db = createDb();

  try {
    const signature = '5'.repeat(88);
    const another = '6'.repeat(88);

    const report = await runWalletAnalysis({
      walletAddress,
      database: db,
      collector: async () => makeCollection([
        makeRecord(signature),
        makeRecord(signature),
        makeRecord(another)
      ]),
      analyzer: ({ tx }) => {
        if (tx.transaction.signatures[0] === signature) {
          throw new Error('Test analysis failure');
        }
      }
    });

    assert.equal(report.failed, 1);
    assert.equal(report.duplicateInBatch, 1);
    assert.equal(report.analyzed, 1);
    assert.equal(report.errors.length, 1);
  } finally {
    db.close();
  }
});

test('never processes more than 50 records', async () => {
  const db = createDb();

  try {
    const records = Array.from(
      { length: 55 },
      (_, i) => makeRecord(String(i + 1).padStart(88, '5'))
    );

    let calls = 0;

    const report = await runWalletAnalysis({
      walletAddress,
      database: db,
      collector: async () => makeCollection(records),
      analyzer: () => { calls++; }
    });

    assert.equal(report.transactionLimit, 50);
    assert.equal(report.retrieved, 50);
    assert.equal(report.analyzed, 50);
    assert.equal(calls, 50);
  } finally {
    db.close();
  }
});

test('preserves incomplete collection status', async () => {
  const db = createDb();

  try {
    const report = await runWalletAnalysis({
      walletAddress,
      database: db,
      collector: async () => makeCollection([], false),
      analyzer: () => assert.fail('No transaction should be analysed')
    });

    assert.equal(report.collectionComplete, false);
    assert.equal(report.historicalCoverageVerified, false);
    assert.equal(report.qualifiedForWalletRanking, false);
    assert.equal(report.tradingExecuted, false);
  } finally {
    db.close();
  }
});
