import assert from 'node:assert/strict';
import { analyzeWalletTransaction } from './transaction-analyzer.js';

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const token = 'So11111111111111111111111111111111111111112';

const accountUsdc = '3hZjWjVRKndqfKrVWuBJUzjJffTvJAjAhdZpQsRipxSG';
const accountToken = 'EunHLeqeJKvxnCPQSytnBP63HJVk2fbHceiKKpngyAo8';

const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

function makeTx({ err = null, pre = [], post = [] } = {}) {
  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [
          { pubkey: wallet, signer: true },
          { pubkey: accountUsdc },
          { pubkey: accountToken }
        ]
      }
    },
    meta: {
      err,
      fee: 5000,
      preBalances: [1000000000, 0, 0],
      postBalances: [999995000, 0, 0],
      preTokenBalances: pre,
      postTokenBalances: post
    }
  };
}

const balance = (mint, accountIndex, amount, owner = wallet) => ({
  accountIndex,
  owner,
  mint,
  uiTokenAmount: {
    amount: String(amount),
    decimals: 6
  }
});

const tests = [
  {
    name: 'Possible token-to-token swap',
    tx: makeTx({
      pre: [balance(usdc, 1, '100000000')],
      post: [
        balance(usdc, 1, '90000000'),
        balance(token, 2, '10000000')
      ]
    }),
    expected: 'SWAP_CANDIDATE'
  },
  {
    name: 'Single-token transfer',
    tx: makeTx({
      post: [balance(usdc, 1, '10000000')]
    }),
    expected: 'TOKEN_TRANSFER_OR_SINGLE_ASSET'
  },
  {
    name: 'Failed transaction',
    tx: makeTx({
      err: { InstructionError: [0, 'Custom'] }
    }),
    expected: 'FAILED'
  },
  {
    name: 'Missing execution status',
    tx: (() => {
      const tx = makeTx();
      delete tx.meta.err;
      return tx;
    })(),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Missing SOL balance arrays',
    tx: (() => {
      const tx = makeTx();
      delete tx.meta.preBalances;
      return tx;
    })(),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Invalid transaction signature',
    tx: (() => {
      const tx = makeTx();
      tx.transaction.signatures[0] = 'invalid';
      return tx;
    })(),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Malformed raw token amount',
    tx: makeTx({
      post: [{
        ...balance(usdc, 1, '10000000'),
        uiTokenAmount: {
          amount: 'not-a-number',
          decimals: 6
        }
      }]
    }),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Invalid token account index',
    tx: makeTx({
      post: [balance(usdc, 9, '10000000')]
    }),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Duplicate token account index',
    tx: makeTx({
      post: [
        balance(usdc, 1, '10000000'),
        balance(token, 1, '20000000')
      ]
    }),
    expected: 'INCOMPLETE'
  },
  {
    name: 'Other wallet token balance is not counted',
    tx: makeTx({
      post: [
        balance(usdc, 1, '10000000',
          'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC')
      ]
    }),
    expected: 'AMBIGUOUS'
  }
];

for (const test of tests) {
  const result = analyzeWalletTransaction(test.tx, wallet);

  assert.equal(result.status, test.expected, test.name);
  assert.equal(result.verifiedTrade, false, test.name);

  console.log('PASS:', test.name, '=>', result.status);
}

// Exact raw arithmetic must be preserved beyond JavaScript's safe integer range.
const largeRaw = '900719925474099312345';
const largeTx = makeTx({
  pre: [balance(usdc, 1, largeRaw)],
  post: [balance(usdc, 1, '900719925474099312346')]
});

const largeResult = analyzeWalletTransaction(largeTx, wallet);
assert.equal(largeResult.accountTokenChanges[0].changeRaw, '1');
assert.equal(largeResult.verifiedTrade, false);
console.log('PASS: Exact BigInt raw amount arithmetic');

// Invalid wallet address must be rejected.
assert.throws(
  () => analyzeWalletTransaction(makeTx(), 'invalid-address')
);
console.log('PASS: Invalid wallet address rejected');

console.log('\nAll transaction integrity tests passed.');
