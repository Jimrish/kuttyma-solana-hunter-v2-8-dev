import assert from 'node:assert/strict';
import { analyzeWalletTransaction } from './transaction-analyzer.js';

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const tokenAccount = '3hZjWjVRKndqfKrVWuBJUzjJffTvJAjAhdZpQsRipxSG';

const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

function makeTx(preLamports, postLamports, preTokens, postTokens) {
  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [
          { pubkey: wallet, signer: true },
          { pubkey: tokenAccount }
        ]
      }
    },
    meta: {
      err: null,
      fee: 5000,
      preBalances: [preLamports, 0],
      postBalances: [postLamports, 0],
      preTokenBalances: preTokens,
      postTokenBalances: postTokens
    }
  };
}

const tokenBalance = amount => ({
  accountIndex: 1,
  owner: wallet,
  mint: usdc,
  uiTokenAmount: {
    amount: String(amount),
    decimals: 6
  }
});

const solToToken = analyzeWalletTransaction(
  makeTx(1000000000, 899995000, [], [tokenBalance('10000000')]),
  wallet
);

assert.equal(solToToken.status, 'SWAP_CANDIDATE');
assert.equal(solToToken.candidateType, 'SOL_TO_TOKEN');
assert.equal(solToToken.verifiedTrade, false);
console.log('PASS: SOL to token candidate remains unverified');

const tokenToSol = analyzeWalletTransaction(
  makeTx(1000000000, 1099995000, [tokenBalance('10000000')], []),
  wallet
);

assert.equal(tokenToSol.status, 'SWAP_CANDIDATE');
assert.equal(tokenToSol.candidateType, 'TOKEN_TO_SOL');
assert.equal(tokenToSol.verifiedTrade, false);
console.log('PASS: Token to SOL candidate remains unverified');

const noSwap = analyzeWalletTransaction(
  makeTx(1000000000, 999995000, [], []),
  wallet
);

assert.equal(noSwap.status, 'AMBIGUOUS');
assert.equal(noSwap.verifiedTrade, false);
console.log('PASS: No-swap transaction remains ambiguous');

console.log('All SOL detection tests passed.');
