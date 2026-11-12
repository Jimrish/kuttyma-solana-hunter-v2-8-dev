import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initializeSmartMoneyDatabase } from '../database.js';
import { discoverWalletCandidates } from '../wallet-discovery.js';

const db = initializeSmartMoneyDatabase(new Database(':memory:'));

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';
const tokenA = 'So11111111111111111111111111111111111111112';
const tokenB = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const accountA = '3hZjWjVRKndqfKrVWuBJUzjJffTvJAjAhdZpQsRipxSG';
const accountB = 'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
const program = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

const tx = {
  slot: 123,
  blockTime: 1700000000,
  transaction: {
    signatures: [signature],
    message: {
      accountKeys: [
        { pubkey: wallet, signer: true },
        { pubkey: accountA },
        { pubkey: program },
        { pubkey: accountB }
      ],
      instructions: [{ programId: program }]
    }
  },
  meta: {
    err: null,
    fee: 5000,
    preBalances: [1000000, 0, 0, 0],
    postBalances: [1000000, 0, 0, 0],
    preTokenBalances: [
      {
        accountIndex: 1,
        mint: tokenA,
        owner: wallet,
        uiTokenAmount: { amount: '100', decimals: 9 }
      },
      {
        accountIndex: 3,
        mint: tokenB,
        owner: wallet,
        uiTokenAmount: { amount: '200', decimals: 6 }
      }
    ],
    postTokenBalances: [
      {
        accountIndex: 1,
        mint: tokenA,
        owner: wallet,
        uiTokenAmount: { amount: '150', decimals: 9 }
      },
      {
        accountIndex: 3,
        mint: tokenB,
        owner: wallet,
        uiTokenAmount: { amount: '170', decimals: 6 }
      }
    ]
  }
};

const report = await discoverWalletCandidates({
  database: db,
  registry: [{
    name: 'Test DEX',
    programId: program,
    role: 'DEX',
    source: 'TEST'
  }],
  fetchSignatures: async () => [{
    signature,
    status: 'SUCCESS'
  }],
  fetchTransaction: async () => tx
});

assert.equal(report.status, 'PARTIAL');
assert.equal(report.transactionsRetrieved, 1);
assert.equal(report.candidatesDiscovered, 1);

const candidate = db.prepare(`
  SELECT address, status, discovery_count
  FROM wallet_candidates
`).get();

assert.equal(candidate.address, wallet);
assert.equal(candidate.status, 'DISCOVERED');

const source = db.prepare(`
  SELECT source_type, source_reference, metadata_json
  FROM wallet_candidate_sources
`).get();

assert.equal(source.source_type, 'DEX_PROGRAM_TRANSACTION');
assert.equal(source.source_reference, signature);

const metadata = JSON.parse(source.metadata_json);
assert.equal(metadata.tradeVerified, false);
assert.equal(metadata.protocolIdentity, 'NOT_INDEPENDENTLY_CONFIRMED');

const run = db.prepare(`
  SELECT status, coverage_json
  FROM discovery_runs
`).get();

assert.equal(run.status, 'PARTIAL');
assert.equal(
  JSON.parse(run.coverage_json).historicalCoverageVerified,
  false
);

console.log('PASS: Candidate stored in isolated database');
console.log('PASS: Transaction signature retained');
console.log('PASS: Candidate remains DISCOVERED');
console.log('PASS: Protocol identity remains unverified');
console.log('PASS: Discovery run remains PARTIAL');

db.close();
console.log('\nAll wallet discovery tests passed.');
