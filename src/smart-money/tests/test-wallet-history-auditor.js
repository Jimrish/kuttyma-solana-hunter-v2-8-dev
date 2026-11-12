import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import bs58 from 'bs58';

import { initializeSmartMoneyDatabase } from '../database.js';
import { auditWalletHistory } from '../wallet-history-auditor.js';

const WALLET = 'FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT';

const signatures = [
  bs58.encode(Buffer.alloc(64, 1)),
  bs58.encode(Buffer.alloc(64, 2)),
  bs58.encode(Buffer.alloc(64, 3))
];

function setup() {
  const database = initializeSmartMoneyDatabase(new Database(':memory:'));

  database.prepare(`
    INSERT INTO wallet_candidates (address, status)
    VALUES (?, 'DISCOVERED')
  `).run(WALLET);

  return database;
}

test('paginates signatures and records retrieved transactions as incomplete', async () => {
  const database = setup();

  try {
    let calls = 0;

    const report = await auditWalletHistory({
      database,
      walletAddress: WALLET,
      pageSize: 2,
      maxPages: 3,
      maxTransactions: 5,

      fetchSignatures: async (_address, options) => {
        calls++;

        if (calls === 1) {
          assert.equal(options.limit, 2);
          return [
            { signature: signatures[0], slot: 10, blockTime: 100, status: 'SUCCESS' },
            { signature: signatures[1], slot: 11, blockTime: 110, status: 'SUCCESS' }
          ];
        }

        assert.equal(options.before, signatures[1]);

        return [
          { signature: signatures[2], slot: 12, blockTime: 120, status: 'SUCCESS' }
        ];
      },

      fetchTransaction: async () => ({ meta: { err: null } })
    });

    assert.equal(report.status, 'INCOMPLETE');
    assert.equal(report.signaturesDiscovered, 3);
    assert.equal(report.transactionsRetrieved, 3);
    assert.equal(report.paginationExhausted, true);
    assert.equal(report.historyCoverageComplete, false);

    const audit = database.prepare(
      'SELECT status, coverage_complete FROM wallet_audits WHERE id = ?'
    ).get(report.auditId);

    assert.equal(audit.status, 'INCOMPLETE');
    assert.equal(audit.coverage_complete, 0);
  } finally {
    database.close();
  }
});

test('deduplicates signatures across pages', async () => {
  const database = setup();

  try {
    const report = await auditWalletHistory({
      database,
      walletAddress: WALLET,
      pageSize: 2,
      maxPages: 2,
      maxTransactions: 4,

      fetchSignatures: async (_address, options) => {
        if (!options.before) {
          return [
            { signature: signatures[0], status: 'SUCCESS' },
            { signature: signatures[1], status: 'SUCCESS' }
          ];
        }

        return [
          { signature: signatures[1], status: 'SUCCESS' },
          { signature: signatures[2], status: 'SUCCESS' }
        ];
      },

      fetchTransaction: async () => ({ meta: { err: null } })
    });

    assert.equal(report.signaturesDiscovered, 3);

    const count = database.prepare(
      'SELECT COUNT(*) AS count FROM wallet_transactions'
    ).get().count;

    assert.equal(count, 3);
  } finally {
    database.close();
  }
});

test('records failed transactions without treating them as retrieved', async () => {
  const database = setup();

  try {
    const report = await auditWalletHistory({
      database,
      walletAddress: WALLET,
      pageSize: 2,
      maxPages: 1,

      fetchSignatures: async () => [
        { signature: signatures[0], status: 'FAILED' },
        { signature: signatures[1], status: 'SUCCESS' }
      ],

      fetchTransaction: async () => ({ meta: { err: null } })
    });

    assert.equal(report.failedTransactions, 1);
    assert.equal(report.transactionsRetrieved, 1);

    const failed = database.prepare(`
      SELECT transaction_status
      FROM wallet_transactions
      WHERE signature = ?
    `).get(signatures[0]);

    assert.equal(failed.transaction_status, 'FAILED');
  } finally {
    database.close();
  }
});

test('records transaction retrieval errors and never verifies history', async () => {
  const database = setup();

  try {
    const report = await auditWalletHistory({
      database,
      walletAddress: WALLET,
      pageSize: 1,
      maxPages: 1,

      fetchSignatures: async () => [
        { signature: signatures[0], status: 'SUCCESS' }
      ],

      fetchTransaction: async () => {
        throw new Error('Simulated RPC failure');
      }
    });

    assert.equal(report.transactionErrors, 1);
    assert.equal(report.transactionsRetrieved, 0);
    assert.equal(report.historyCoverageComplete, false);

    const row = database.prepare(`
      SELECT transaction_status, verification_status
      FROM wallet_transactions
      WHERE signature = ?
    `).get(signatures[0]);

    assert.equal(row.transaction_status, 'ERROR');
    assert.equal(row.verification_status, 'PENDING');
  } finally {
    database.close();
  }
});
