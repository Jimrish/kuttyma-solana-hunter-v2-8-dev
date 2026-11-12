import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  initializeWalletAuditDatabase,
  runWalletHistoryAudit
} from './wallet-history-audit-runner.js';

const wallet = '11111111111111111111111111111111';
const signatures = ['5'.repeat(88), '6'.repeat(88)];

function makeTransaction(signature) {
  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [{ pubkey: wallet, signer: true }],
        instructions: []
      }
    },
    meta: {
      err: null,
      fee: 5000,
      preBalances: [1000000000],
      postBalances: [999995000],
      preTokenBalances: [],
      postTokenBalances: []
    },
    slot: 12345,
    blockTime: 1700000000
  };
}

function setup() {
  const database = initializeWalletAuditDatabase(
    new Database(':memory:')
  );

  let retrievalCalls = 0;

  const dependencies = {
    discoverAccounts: async owner => ({
      owner,
      accounts: []
    }),

    fetchSignatures: async () => ({
      signatures: signatures.map((signature, index) => ({
        signature,
        slot: 12345 - index,
        blockTime: 1700000000
      })),
      signatureCount: signatures.length,
      pagesFetched: 1,
      completePagination: true,
      terminationReason: 'END_OF_AVAILABLE_SIGNATURES'
    }),

    fetchTransactions: async (requested, options) => {
      retrievalCalls++;

      assert.ok(requested.length <= options.maxTransactions);

      return {
        requested: requested.length,
        retrieved: requested.length,
        missing: 0,
        errors: 0,
        invalid: 0,
        limitReached: false,
        retrievalComplete: true,
        records: requested.map(signature => ({
          signature,
          status: 'RETRIEVED',
          transaction: makeTransaction(signature)
        }))
      };
    }
  };

  return {
    database,
    dependencies,
    getRetrievalCalls: () => retrievalCalls
  };
}

test('audit resumes in bounded batches and remains unverified', async () => {
  const ctx = setup();

  const first = await runWalletHistoryAudit({
    walletAddress: wallet,
    database: ctx.database,
    dependencies: ctx.dependencies,
    limits: {
      transactionBatchSize: 1,
      maxBatchesPerInvocation: 1
    }
  });

  assert.equal(first.status, 'IN_PROGRESS');
  assert.equal(first.transactionsRetrieved, 1);
  assert.equal(first.batchesProcessed, 1);
  assert.equal(ctx.getRetrievalCalls(), 1);

  const second = await runWalletHistoryAudit({
    walletAddress: wallet,
    database: ctx.database,
    runId: first.runId,
    dependencies: ctx.dependencies,
    limits: {
      transactionBatchSize: 1,
      maxBatchesPerInvocation: 1
    }
  });

  assert.equal(second.status, 'AUDIT_PENDING');
  assert.equal(second.transactionsRetrieved, 2);
  assert.equal(second.transactionsAnalyzed, 2);
  assert.equal(ctx.getRetrievalCalls(), 2);

  assert.equal(second.report.historyVerified, false);
  assert.equal(second.report.qualifiedForWalletRanking, false);
  assert.equal(second.report.canEvaluateWinRate, false);

  const stored = ctx.database.prepare(`
    SELECT COUNT(*) AS count
    FROM transaction_analysis
  `).get();

  assert.equal(stored.count, 2);

  const verified = ctx.database.prepare(`
    SELECT COUNT(*) AS count
    FROM transaction_analysis
    WHERE verified_trade = 1
       OR historical_coverage_verified = 1
  `).get();

  assert.equal(verified.count, 0);

  ctx.database.close();
});

test('audit rejects a run belonging to another wallet', async () => {
  const ctx = setup();

  const first = await runWalletHistoryAudit({
    walletAddress: wallet,
    database: ctx.database,
    dependencies: ctx.dependencies,
    limits: { maxBatchesPerInvocation: 1 }
  });

  await assert.rejects(
    runWalletHistoryAudit({
      walletAddress: '11111111111111111111111111111112',
      database: ctx.database,
      runId: first.runId,
      dependencies: ctx.dependencies
    }),
    /does not belong to this wallet/
  );

  ctx.database.close();
});
