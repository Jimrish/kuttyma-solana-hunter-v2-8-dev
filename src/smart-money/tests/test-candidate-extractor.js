import assert from 'node:assert/strict';
import { extractDexTraderCandidates } from '../candidate-extractor.js';

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';
const other = 'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
const tokenA = 'So11111111111111111111111111111111111111112';
const tokenB = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const accountA = '3hZjWjVRKndqfKrVWuBJUzjJffTvJAjAhdZpQsRipxSG';
const accountB = 'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
const program = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

function balance(accountIndex, mint, owner, amount) {
  return {
    accountIndex,
    mint,
    owner,
    uiTokenAmount: { amount, decimals: 9 }
  };
}

function makeTx({
  signer = wallet,
  owner = wallet,
  err = null,
  programId = program,
  preA = '100',
  postA = '90',
  preB = null,
  postB = null,
  preSol = 1_000_000,
  postSol = 1_000_000,
  fee = 5_000
} = {}) {
  const preTokenBalances = [
    balance(1, tokenA, owner, preA)
  ];
  const postTokenBalances = [
    balance(1, tokenA, owner, postA)
  ];

  if (preB !== null && postB !== null) {
    preTokenBalances.push(balance(3, tokenB, owner, preB));
    postTokenBalances.push(balance(3, tokenB, owner, postB));
  }

  return {
    slot: 123,
    blockTime: 1700000000,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [
          { pubkey: signer, signer: true },
          { pubkey: accountA },
          { pubkey: program, signer: false },
          { pubkey: accountB }
        ],
        instructions: [{ programId }]
      }
    },
    meta: {
      err,
      fee,
      preBalances: [preSol, 0, 0, 0],
      postBalances: [postSol, 0, 0, 0],
      preTokenBalances,
      postTokenBalances
    }
  };
}

// Two different token mints move in opposite directions.
const tokenToToken = extractDexTraderCandidates(
  makeTx({
    preA: '100',
    postA: '150',
    preB: '200',
    postB: '170'
  }),
  [program]
);

assert.equal(tokenToToken.status, 'CANDIDATES_FOUND');
assert.equal(tokenToToken.candidates.length, 1);
assert.equal(
  tokenToToken.candidates[0].evidenceType,
  'OPPOSITE_TOKEN_MINT_MOVEMENTS'
);
assert.equal(tokenToToken.candidates[0].walletAddress, wallet);
assert.equal(tokenToToken.candidates[0].verificationStatus, 'PENDING');
console.log('PASS: Opposite movements across two token mints discovered');

// One-sided token movement with no meaningful SOL movement is rejected.
const oneSided = extractDexTraderCandidates(
  makeTx({ preA: '100', postA: '90' }),
  [program]
);

assert.equal(oneSided.status, 'NO_TRADER_CANDIDATE');
console.log('PASS: One-sided token movement rejected');

// Token received while meaningful SOL is spent.
const solToToken = extractDexTraderCandidates(
  makeTx({
    preA: '100',
    postA: '150',
    preSol: 1_000_000,
    postSol: 800_000,
    fee: 5_000
  }),
  [program]
);

assert.equal(solToToken.status, 'CANDIDATES_FOUND');
assert.equal(
  solToToken.candidates[0].evidenceType,
  'TOKEN_AND_SOL_MOVEMENTS'
);
console.log('PASS: SOL-to-token movement discovered');

// Token spent while meaningful SOL is received.
const tokenToSol = extractDexTraderCandidates(
  makeTx({
    preA: '150',
    postA: '100',
    preSol: 1_000_000,
    postSol: 1_200_000
  }),
  [program]
);

assert.equal(tokenToSol.status, 'CANDIDATES_FOUND');
console.log('PASS: Token-to-SOL movement discovered');

// A SOL change below the threshold is not sufficient.
const tinySolChange = extractDexTraderCandidates(
  makeTx({
    preA: '100',
    postA: '150',
    preSol: 1_000_000,
    postSol: 950_000,
    fee: 5_000
  }),
  [program]
);

assert.equal(tinySolChange.status, 'NO_TRADER_CANDIDATE');
console.log('PASS: Below-threshold SOL movement rejected');

// A different signer does not qualify when the token owner is another wallet.
const unrelatedSigner = extractDexTraderCandidates(
  makeTx({
    signer: wallet,
    owner: other,
    preA: '100',
    postA: '150',
    preB: '200',
    postB: '170'
  }),
  [program]
);

assert.equal(unrelatedSigner.candidates.length, 0);
console.log('PASS: Unrelated signer excluded');

const noProgram = extractDexTraderCandidates(
  makeTx({ programId: accountA }),
  [program]
);

assert.equal(noProgram.status, 'NO_CANDIDATE_PROGRAM_MATCH');
console.log('PASS: Transaction without candidate program excluded');

const failed = extractDexTraderCandidates(
  makeTx({ err: { InstructionError: [0, 'Custom'] } }),
  [program]
);

assert.equal(failed.status, 'FAILED');
console.log('PASS: Failed transaction excluded');

const noMovement = extractDexTraderCandidates(
  makeTx({ preA: '100', postA: '100' }),
  [program]
);

assert.equal(noMovement.status, 'NO_TRADER_CANDIDATE');
console.log('PASS: Unchanged token balance excluded');

const noPrograms = extractDexTraderCandidates(makeTx(), []);

assert.equal(noPrograms.status, 'NO_CANDIDATE_PROGRAMS');
console.log('PASS: Empty candidate program list rejected');

console.log('\nAll candidate extractor tests passed.');
