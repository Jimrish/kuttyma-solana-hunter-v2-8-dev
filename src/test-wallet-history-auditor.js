import test from 'node:test';
import assert from 'node:assert/strict';

import { auditWalletHistory } from './wallet-history-auditor.js';

const WALLET = '11111111111111111111111111111111';
const SIGNATURE = 'A'.repeat(88);

function fixture() {
  const transaction = {
    transaction: {
      signatures: [SIGNATURE]
    }
  };

  const collection = {
    walletAddress: WALLET,
    collectionComplete: true,
    tokenAccountsDiscovered: 0,
    addressesSelected: 1,
    addressLimitReached: false,
    signaturesDiscovered: 1,
    addressReports: [{
      address: WALLET,
      signatureCount: 1,
      pagesFetched: 1,
      completePagination: true,
      terminationReason: 'END_OF_AVAILABLE_SIGNATURES'
    }],
    transactions: {
      requested: 1,
      retrieved: 1,
      missing: 0,
      errors: 0,
      invalid: 0,
      limitReached: false,
      records: [{
        signature: SIGNATURE,
        status: 'RETRIEVED',
        transaction
      }]
    },
    failures: []
  };

  const analysisRecords = [{
    walletAddress: WALLET,
    signature: SIGNATURE,
    classification: 'NO_CANDIDATE',
    runStatus: 'COMPLETED',
    verifiedTrade: false
  }];

  return { collection, analysisRecords };
}

test('complete provider pagination still cannot certify lifetime history', () => {
  const data = fixture();

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.coverage.collectionComplete, true);
  assert.equal(result.coverage.analysisCoverageComplete, true);
  assert.equal(result.historyVerified, false);
  assert.equal(result.qualifiedForWalletRanking, false);
  assert.equal(result.canEvaluateWinRate, false);
  assert.equal(
    result.status,
    'PENDING_HISTORICAL_ACCOUNT_COVERAGE'
  );
});

test('incomplete signature pagination prevents certification', () => {
  const data = fixture();
  data.collection.addressReports[0].completePagination = false;

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.status, 'INCOMPLETE_COLLECTION');
  assert.equal(result.historyVerified, false);
});

test('missing transaction retrieval prevents certification', () => {
  const data = fixture();
  data.collection.transactions.missing = 1;
  data.collection.transactions.retrieved = 0;
  data.collection.transactions.records = [];

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.coverage.transactionCoverageComplete, false);
  assert.equal(result.historyVerified, false);
});

test('missing transaction analysis prevents certification', () => {
  const data = fixture();
  data.analysisRecords = [];

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.coverage.analysisCoverageComplete, false);
  assert.equal(result.status, 'INCOMPLETE_TRANSACTION_ANALYSIS');
});

test('unverified swap candidate remains unresolved', () => {
  const data = fixture();

  data.analysisRecords[0].classification =
    'CORROBORATED_CANDIDATE_UNVERIFIED';

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.counts.unresolvedSwapCandidates, 1);
  assert.equal(result.status, 'PENDING_TRADE_VERIFICATION');
  assert.equal(result.historyVerified, false);
});

test('analysis for another wallet is rejected', () => {
  const data = fixture();

  data.analysisRecords[0].walletAddress =
    '22222222222222222222222222222222';

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.coverage.analysisCoverageComplete, false);
  assert.equal(result.historyVerified, false);
});

test('collection failures prevent certification', () => {
  const data = fixture();
  data.collection.failures = [{
    stage: 'SIGNATURE_PAGINATION',
    error: 'RPC timeout'
  }];

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.status, 'INCOMPLETE_COLLECTION');
  assert.ok(result.reasons.includes('COLLECTION_REPORTED_FAILURES'));
});

test('duplicate analysis records are rejected', () => {
  const data = fixture();
  data.analysisRecords.push({ ...data.analysisRecords[0] });

  const result = auditWalletHistory({
    walletAddress: WALLET,
    ...data
  });

  assert.equal(result.coverage.analysisCoverageComplete, false);
  assert.equal(result.historyVerified, false);
});
