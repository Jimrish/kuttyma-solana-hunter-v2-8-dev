import assert from 'node:assert/strict';
import fs from 'node:fs';
import bs58 from 'bs58';

import {
  inspectJupiterV6Swap,
  JUPITER_V6_PROGRAM_ID
} from './jupiter-v6-decoder.js';

const fixture = JSON.parse(
  fs.readFileSync(
    'data/jupiter-real-transaction-fixture.json',
    'utf8'
  )
);

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';

const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const token = 'So11111111111111111111111111111111111111112';

assert.equal(fixture.executionSucceeded, true);
assert.equal(fixture.version, 0);
assert.equal(fixture.instructions.length, 3);

const decodeInstruction = item => ({
  programId: JUPITER_V6_PROGRAM_ID,
  data: bs58.encode(Buffer.from(item.fullDataHex, 'hex')),
  accounts: []
});

const topInstructions = fixture.instructions
  .filter(item => item.location.startsWith('TOP_'))
  .map(decodeInstruction);

const innerInstructions = fixture.instructions
  .filter(item => item.location.startsWith('INNER_'))
  .map(decodeInstruction);

const tx = {
  transaction: {
    signatures: [fixture.signature],
    message: {
      accountKeys: [
        wallet,
        '11111111111111111111111111111111',
        'ComputeBudget111111111111111111111111111111'
      ],
      instructions: topInstructions
    }
  },
  meta: {
    err: null,
    preTokenBalances: [
      {
        accountIndex: 1,
        owner: wallet,
        mint: usdc,
        uiTokenAmount: {
          amount: '100000000',
          uiAmountString: '100',
          decimals: 6
        }
      }
    ],
    postTokenBalances: [
      {
        accountIndex: 1,
        owner: wallet,
        mint: usdc,
        uiTokenAmount: {
          amount: '90000000',
          uiAmountString: '90',
          decimals: 6
        }
      },
      {
        accountIndex: 2,
        owner: wallet,
        mint: token,
        uiTokenAmount: {
          amount: '10000000',
          uiAmountString: '10',
          decimals: 6
        }
      }
    ],
    innerInstructions: [
      {
        index: 3,
        instructions: innerInstructions
      }
    ]
  }
};

const result = inspectJupiterV6Swap(tx, wallet);

assert.equal(result.status, 'JUPITER_SWAP_CANDIDATE');
assert.equal(result.candidate, true);
assert.equal(result.verifiedTrade, false);
assert.equal(result.instructionCount, 1);
assert.equal(result.signature, fixture.signature);

console.log('PASS: Real Jupiter route bytes recognized');
console.log('PASS: Unrecognized top-level instruction ignored');
console.log('PASS: Inner event-CPI not counted as another swap');
console.log('PASS: Exactly one recognized route instruction');
console.log('PASS: Result remains an unverified candidate');

console.log('\nReal-fixture instruction regression passed.');
console.log('Note: Token balances in this test are synthetic.');
