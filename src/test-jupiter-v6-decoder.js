import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {
  inspectJupiterV6Swap,
  JUPITER_V6_PROGRAM_ID
} from './jupiter-v6-decoder.js';

const wallet = '11111111111111111111111111111111';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sol = 'So11111111111111111111111111111111111111112';

const signature =
  '6pc4LiB8KHAPvbUbkozrTcPL5zXspYBdATv5raNDyVbhiKjrKokLb9o111kxTD5KkPVd7UBSCcFcnWFkrJ82Hu6';

const balance = (mint, amount) => ({
  accountIndex: mint === usdc ? 1 : 2,
  owner: wallet,
  mint,
  uiTokenAmount: {
    amount: String(BigInt(Math.round(amount * 1_000_000))),
    uiAmountString: String(amount),
    decimals: 6
  }
});

function makeTx({ inner = false, pre = [], post = [], err = null } = {}) {
  const instruction = {
    programId: JUPITER_V6_PROGRAM_ID,
    accounts: [0],
    data: bs58.encode(Buffer.from('e517cb977ae3ad2a', 'hex'))
  };

  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [
          wallet,
          '11111111111111111111111111111111',
          'ComputeBudget111111111111111111111111111111'
        ],
        instructions: inner ? [] : [instruction]
      }
    },
    meta: {
      err,
      preTokenBalances: pre,
      postTokenBalances: post,
      innerInstructions: inner
        ? [{ index: 0, instructions: [instruction] }]
        : []
    }
  };
}

const twoSided = {
  pre: [balance(usdc, 100)],
  post: [balance(usdc, 90), balance(sol, 10)]
};

const top = inspectJupiterV6Swap(
  makeTx(twoSided),
  wallet
);
assert.equal(top.status, 'JUPITER_SWAP_CANDIDATE');
assert.equal(top.candidate, true);
assert.equal(top.verifiedTrade, false);
console.log('PASS: Top-level Jupiter instruction detected');

const inner = inspectJupiterV6Swap(
  makeTx({ ...twoSided, inner: true }),
  wallet
);
assert.equal(inner.status, 'JUPITER_SWAP_CANDIDATE');
console.log('PASS: Inner Jupiter instruction detected');

const failed = inspectJupiterV6Swap(
  makeTx({ ...twoSided, err: { InstructionError: [0, 'Custom'] } }),
  wallet
);
assert.equal(failed.status, 'FAILED');
console.log('PASS: Failed transaction rejected');

const invalidSignature = makeTx(twoSided);
invalidSignature.transaction.signatures[0] = 'invalid';
assert.equal(
  inspectJupiterV6Swap(invalidSignature, wallet).status,
  'INCOMPLETE'
);
console.log('PASS: Invalid signature rejected');

const missingBalances = makeTx();
delete missingBalances.meta.preTokenBalances;
assert.equal(
  inspectJupiterV6Swap(missingBalances, wallet).status,
  'INCOMPLETE'
);
console.log('PASS: Missing token balances rejected');

const noJupiter = makeTx();
noJupiter.transaction.message.instructions = [];
assert.equal(
  inspectJupiterV6Swap(noJupiter, wallet).status,
  'NO_JUPITER_INSTRUCTION'
);
console.log('PASS: Non-Jupiter transaction rejected');

const oneSided = inspectJupiterV6Swap(
  makeTx({ post: [balance(usdc, 10)] }),
  wallet
);
assert.equal(
  oneSided.status,
  'JUPITER_INSTRUCTION_WITHOUT_TWO_SIDED_TOKEN_MOVEMENT'
);
console.log('PASS: One-sided movement rejected');

const missingStatus = makeTx(twoSided);
delete missingStatus.meta.err;
assert.equal(
  inspectJupiterV6Swap(missingStatus, wallet).status,
  'INCOMPLETE'
);
console.log('PASS: Missing execution status rejected');

// Unknown Jupiter instruction must not be treated as a swap.
const unsupported = makeTx(twoSided);
unsupported.transaction.message.instructions[0].data =
  bs58.encode(Buffer.from('0102030405060708', 'hex'));

assert.equal(
  inspectJupiterV6Swap(unsupported, wallet).status,
  'JUPITER_NON_SWAP_OR_UNSUPPORTED_INSTRUCTION'
);
console.log('PASS: Unknown Jupiter instruction rejected');

// Jupiter create_token_account must not be treated as a swap.
const createTokenAccount = makeTx(twoSided);
createTokenAccount.transaction.message.instructions[0].data =
  bs58.encode(Buffer.from('b9a2b56974807293', 'hex'));

assert.equal(
  inspectJupiterV6Swap(createTokenAccount, wallet).status,
  'JUPITER_NON_SWAP_OR_UNSUPPORTED_INSTRUCTION'
);
console.log('PASS: create_token_account is not classified as a swap');

console.log('\nAll Jupiter V6 decoder tests passed.');
