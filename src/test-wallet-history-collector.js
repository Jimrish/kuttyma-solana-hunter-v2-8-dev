import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { collectWalletHistory } from './wallet-history-collector.js';

const wallet = '11111111111111111111111111111111';
const tokenAccount = 'Vote111111111111111111111111111111111111111';
const sig = char => bs58.encode(Buffer.alloc(64, char.charCodeAt(0)));

const dependencies = {
  discoverAccounts: async owner => ({
    owner,
    accounts: [{ accountAddress: tokenAccount }]
  }),

  fetchSignatures: async address => ({
    signatures: [{
      signature: address === wallet ? sig('a') : sig('b'),
      slot: address === wallet ? 200 : 100
    }],
    signatureCount: 1,
    pagesFetched: 1,
    completePagination: true,
    terminationReason: 'END_OF_AVAILABLE_SIGNATURES'
  }),

  fetchTransactions: async signatures => ({
    requested: signatures.length,
    retrieved: signatures.length,
    missing: 0,
    errors: 0,
    invalid: 0,
    limitReached: false,
    retrievalComplete: true,
    records: signatures.map(signature => ({
      signature,
      status: 'RETRIEVED',
      transaction: { signature },
      verifiedTrade: false
    }))
  })
};

// Successful collection is not the same as verified history.
const result = await collectWalletHistory(wallet, dependencies);

assert.equal(result.status, 'COLLECTION_COMPLETE_NOT_AUDITED');
assert.equal(result.signaturesDiscovered, 2);
assert.equal(result.transactions.retrieved, 2);
assert.equal(result.historicalCoverageVerified, false);
assert.equal(result.qualifiedForWalletRanking, false);
console.log('PASS: Successful collection remains unaudited');

// Pagination failure must mark collection incomplete.
const failedPagination = await collectWalletHistory(wallet, {
  ...dependencies,
  fetchSignatures: async () => ({
    signatures: [],
    signatureCount: 0,
    pagesFetched: 1,
    completePagination: false,
    terminationReason: 'RPC_ERROR'
  })
});

assert.equal(failedPagination.collectionComplete, false);
assert.equal(failedPagination.status, 'INCOMPLETE');
console.log('PASS: Pagination failure marks collection incomplete');

// Address safety limit must be reported.
const limited = await collectWalletHistory(wallet, {
  ...dependencies,
  discoverAccounts: async owner => ({
    owner,
    accounts: Array.from({ length: 3 }, (_, i) => ({
      accountAddress: tokenAccount
    })).map((item, i) => ({
      ...item,
      accountAddress: i === 0
        ? tokenAccount
        : i === 1
          ? 'SysvarRent111111111111111111111111111111111'
          : 'Stake11111111111111111111111111111111111111'
    }))
  })
}, {
  maxAddresses: 2,
  maxPagesPerAddress: 2,
  maxSignaturesPerAddress: 200,
  maxTransactions: 200
});

assert.equal(limited.addressLimitReached, true);
assert.equal(limited.collectionComplete, false);
console.log('PASS: Address safety limit marks collection incomplete');

console.log('\nAll wallet history collector tests passed.');

// False success report with missing records must be rejected.
const falseSuccess = await collectWalletHistory(wallet, {
  ...dependencies,
  fetchTransactions: async () => ({
    requested: 2,
    retrieved: 2,
    missing: 0,
    errors: 0,
    invalid: 0,
    limitReached: false,
    retrievalComplete: true,
    records: []
  })
});

assert.equal(falseSuccess.collectionComplete, false);
assert.equal(falseSuccess.status, 'INCOMPLETE');
console.log('PASS: False transaction success with missing records rejected');

// Wrong signature in transaction records must be rejected.
const wrongSignature = await collectWalletHistory(wallet, {
  ...dependencies,
  fetchTransactions: async signatures => ({
    requested: signatures.length,
    retrieved: signatures.length,
    missing: 0,
    errors: 0,
    invalid: 0,
    limitReached: false,
    retrievalComplete: true,
    records: signatures.map(() => ({
      signature: 'wrong-signature',
      status: 'RETRIEVED',
      transaction: { signature: 'wrong-signature' }
    }))
  })
});

assert.equal(wrongSignature.collectionComplete, false);
console.log('PASS: Wrong transaction signatures rejected');

console.log('All additional collector security tests passed.');
