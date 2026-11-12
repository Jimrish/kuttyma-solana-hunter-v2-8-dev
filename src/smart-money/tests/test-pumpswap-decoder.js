import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';

import {
  inspectPumpSwapV1Sell,
  inspectPumpSwapV1,
  PUMPSWAP_PROGRAM_ID,
  WSOL_MINT,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID
} from '../pumpswap-decoder.js';

export const wallet = '7Na14BaHRCNGybpFZPdYGF5MQbtUzRVLJUAS4gx32nma';
const pool = '3xXQB4NqKav3mQLYMWEimGEKNaScS5BAD25JHvs5PiBz';

const token = '5WHtBSWa4ToMqMTaY4qhKUnQcnE8W7NztwZQVcYj9R92';
export const signature =
  '53bA3SiCYQti62qjMcEfDqpBMuqQUmzyU93AaQcbs7SvtKGiKYvUSvugXL2yupNjkRZmf4JHh4sBchy4SYWJhJuq';

const userBase = 'UserBaseAccount111111111111111111111111111';
const userQuote = 'UserQuoteAccount11111111111111111111111111';
const poolBase = 'PoolBaseAccount111111111111111111111111111';
const poolQuote = 'PoolQuoteAccount111111111111111111111111';

function sellData(baseIn = 32484n, minOut = 1000n) {
  const bytes = Buffer.alloc(24);
  Buffer.from('33e685a4017f83ad', 'hex').copy(bytes);
  bytes.writeBigUInt64LE(baseIn, 8);
  bytes.writeBigUInt64LE(minOut, 16);
  return bs58.encode(bytes);
}

function balance(accountIndex, mint, amount, decimals) {
  return {
    accountIndex,
    owner: wallet,
    mint,
    programId: mint === WSOL_MINT
      ? SPL_TOKEN_PROGRAM_ID
      : TOKEN_2022_PROGRAM_ID,
    uiTokenAmount: {
      amount: String(amount),
      decimals,
      uiAmountString: String(amount)
    }
  };
}

export function makeTx({
  baseMint = WSOL_MINT,
  quoteMint = token,
  baseIn = 32484n,
  inputTransfer = 32484n,
  baseBalanceDecrease = baseIn,
  output = 26415873n,
  minimum = 26195086n,
  includeOutput = true,
  includeOutputBalance = true,
  err = null,
  signer = true,
  data = null,
  includeNativeBalances = true,
  wsolPreBalance = 0,
  wsolPostBalance = 0
} = {}) {
  const quoteDecimals = quoteMint === WSOL_MINT ? 9 : 6;

  const keys = [
    { pubkey: wallet, signer, writable: true },
    pool,
    userBase,
    userQuote,
    poolBase,
    poolQuote,
    baseMint,
    quoteMint
  ];

  const pumpInstruction = {
    programId: PUMPSWAP_PROGRAM_ID,
    accounts: [
      pool,
      wallet,
      'GlobalConfig111111111111111111111111111',
      baseMint,
      quoteMint,
      userBase,
      userQuote,
      poolBase,
      poolQuote
    ],
    data: data || sellData(baseIn, minimum)
  };

  let instructions = [pumpInstruction];
  let pumpIndex = 0;
  let innerGroups = [];

  if (baseMint === WSOL_MINT) {
    instructions = [
      {
        programId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
        parsed: {
          type: 'createIdempotent',
          info: {
            account: userBase,
            mint: WSOL_MINT,
            wallet,
            source: wallet,
            tokenProgram: SPL_TOKEN_PROGRAM_ID
          }
        }
      },
      {
        programId: '11111111111111111111111111111111',
        parsed: {
          type: 'transfer',
          info: {
            source: wallet,
            destination: userBase,
            lamports: Number(baseIn)
          }
        }
      },
      {
        programId: SPL_TOKEN_PROGRAM_ID,
        parsed: {
          type: 'syncNative',
          info: { account: userBase }
        }
      },
      pumpInstruction,
      {
        programId: SPL_TOKEN_PROGRAM_ID,
        parsed: {
          type: 'closeAccount',
          info: {
            account: userBase,
            destination: wallet,
            owner: wallet
          }
        }
      }
    ];

    pumpIndex = 3;

    innerGroups.push({
      index: 0,
      instructions: [
        {
          programId: '11111111111111111111111111111111',
          parsed: {
            type: 'createAccount',
            info: {
              source: wallet,
              newAccount: userBase,
              owner: SPL_TOKEN_PROGRAM_ID,
              lamports: 1488440,
              space: 165
            }
          }
        },
        {
          programId: SPL_TOKEN_PROGRAM_ID,
          parsed: {
            type: 'initializeAccount3',
            info: {
              account: userBase,
              mint: WSOL_MINT,
              owner: wallet
            }
          }
        }
      ]
    });
  }


  const inner = [
    {
      program: 'spl-token',
      programId: baseMint === WSOL_MINT
        ? SPL_TOKEN_PROGRAM_ID
        : TOKEN_2022_PROGRAM_ID,
      parsed: {
        type: 'transferChecked',
        info: {
          source: userBase,
          destination: poolBase,
          authority: wallet,
          mint: baseMint,
          tokenAmount: {
            amount: String(inputTransfer),
            decimals: baseMint === WSOL_MINT ? 9 : 6
          }
        }
      }
    }
  ];

  if (includeOutput) {
    inner.push({
      program: 'spl-token',
      programId: quoteMint === WSOL_MINT
        ? SPL_TOKEN_PROGRAM_ID
        : TOKEN_2022_PROGRAM_ID,
      parsed: {
        type: 'transferChecked',
        info: {
          source: poolQuote,
          destination: userQuote,
          authority: pool,
          mint: quoteMint,
          tokenAmount: {
            amount: String(output),
            decimals: quoteDecimals
          }
        }
      }
    });
  }

  innerGroups.push({ index: pumpIndex, instructions: inner });
  const pre = [
    balance(3, quoteMint, 1000n, quoteDecimals)
  ];

  const post = includeOutputBalance
    ? [balance(3, quoteMint, 1000n + output, quoteDecimals)]
    : [];

  if (baseMint !== WSOL_MINT) {
    pre.push(balance(2, baseMint, 1000000n, 6));
    post.push(balance(
      2, baseMint, 1000000n - baseBalanceDecrease, 6
    ));
  }

  const preBalances = Array(keys.length).fill(0);
  const postBalances = Array(keys.length).fill(0);
  const wsolAccountIndex = keys.indexOf(userBase);

  preBalances[0] = 1000000;
  postBalances[0] = 1000000 - Number(baseMint === WSOL_MINT ? baseIn : 0n);

  preBalances[wsolAccountIndex] = wsolPreBalance;
  postBalances[wsolAccountIndex] = wsolPostBalance;

  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: keys,
        instructions
      }
    },
    meta: {
      err,
      preTokenBalances: pre,
      postTokenBalances: post,
      innerInstructions: innerGroups,
      ...(includeNativeBalances ? { preBalances, postBalances } : {})
    }
  };
}

// 1. WSOL base -> token quote = wallet BUY.
const buy = inspectPumpSwapV1Sell(makeTx(), wallet);

assert.equal(buy.status, 'PUMPSWAP_V1_SELL_CANDIDATE');
assert.equal(buy.walletSide, 'BUY');
assert.equal(buy.spent.amountRaw, '32484');
assert.equal(buy.received.amountRaw, '26415873');
assert.equal(buy.verifiedTrade, false);
console.log('PASS: WSOL base / token quote classified as BUY');

// 2. Token base -> WSOL quote = wallet SELL.
const sell = inspectPumpSwapV1Sell(
  makeTx({
    baseMint: token,
    quoteMint: WSOL_MINT,
    baseIn: 500000n,
    inputTransfer: 500000n,
    output: 900000n,
    minimum: 800000n
  }),
  wallet
);

assert.equal(sell.status, 'PUMPSWAP_V1_SELL_CANDIDATE');
assert.equal(sell.walletSide, 'SELL');
assert.equal(sell.assetMint, token);
console.log('PASS: Token base / WSOL quote classified as SELL');

// 3. Wallet base-token balance mismatch rejected.
const badBaseBalance = inspectPumpSwapV1Sell(
  makeTx({
    baseMint: token,
    quoteMint: WSOL_MINT,
    baseIn: 500000n,
    inputTransfer: 500000n,
    baseBalanceDecrease: 400000n,
    output: 900000n,
    minimum: 800000n
  }),
  wallet
);

assert.equal(badBaseBalance.status, 'INCOMPLETE');
assert.equal(badBaseBalance.candidate, false);
console.log('PASS: Wallet input balance mismatch rejected');

// 4. Input mismatch rejected.
const badInput = inspectPumpSwapV1Sell(
  makeTx({ inputTransfer: 30000n }),
  wallet
);

assert.equal(badInput.status, 'INCOMPLETE');
assert.equal(badInput.candidate, false);
console.log('PASS: Incorrect input amount rejected');

// 4. Missing output transfer rejected.
const missingOutput = inspectPumpSwapV1Sell(
  makeTx({ includeOutput: false }),
  wallet
);

assert.equal(missingOutput.status, 'INCOMPLETE');
console.log('PASS: Missing output transfer rejected');

// 5. Missing output balance rejected.
const missingBalance = inspectPumpSwapV1Sell(
  makeTx({ includeOutputBalance: false }),
  wallet
);

assert.equal(missingBalance.status, 'INCOMPLETE');
console.log('PASS: Missing wallet output balance rejected');

// 6. Actual output below minimum rejected.
const belowMinimum = inspectPumpSwapV1Sell(
  makeTx({ output: 1000n, minimum: 2000n }),
  wallet
);

assert.equal(belowMinimum.status, 'INCOMPLETE');
console.log('PASS: Minimum output violation rejected');

// 7. Failed transaction rejected.
const failed = inspectPumpSwapV1Sell(
  makeTx({ err: { InstructionError: [0, 'Custom'] } }),
  wallet
);

assert.equal(failed.status, 'FAILED');
console.log('PASS: Failed transaction rejected');

// 8. Unknown instruction rejected.
const unsupported = inspectPumpSwapV1Sell(
  makeTx({ data: bs58.encode(Buffer.from('0102030405060708', 'hex')) }),
  wallet
);

assert.equal(unsupported.status, 'PUMPSWAP_UNSUPPORTED_INSTRUCTION');
console.log('PASS: Unknown instruction rejected');

// 9. Missing signer evidence rejected.
const noSigner = inspectPumpSwapV1Sell(
  makeTx({ signer: false }),
  wallet
);

assert.equal(noSigner.status, 'INCOMPLETE');
console.log('PASS: Missing wallet signer evidence rejected');

// 10. Temporary WSOL account must have zero native balance after closure.
const unclosedWsol = inspectPumpSwapV1Sell(
  makeTx({ wsolPostBalance: 1000 }),
  wallet
);
assert.equal(unclosedWsol.status, 'INCOMPLETE');
console.log('PASS: Non-zero temporary WSOL post-balance rejected');

// 11. Missing native balance evidence rejected.
const missingNativeBalances = inspectPumpSwapV1Sell(
  makeTx({ includeNativeBalances: false }),
  wallet
);
assert.equal(missingNativeBalances.status, 'INCOMPLETE');
console.log('PASS: Missing native balance evidence rejected');

// 12. Non-zero pre-transaction temporary account balance rejected.
const preExistingWsol = inspectPumpSwapV1Sell(
  makeTx({ wsolPreBalance: 1000 }),
  wallet
);
assert.equal(preExistingWsol.status, 'INCOMPLETE');
console.log('PASS: Non-zero temporary WSOL pre-balance rejected');

console.log('\nAll PumpSwap decoder tests passed.');


// Synthetic V2 sell fixtures adapted from the existing reconciliation fixture.
function makeV2SellTx(options = {}) {
  const tx = makeTx(options);
  const pump = tx.transaction.message.instructions.find(
    ix => ix.programId === PUMPSWAP_PROGRAM_ID
  );

  const oldData = Buffer.from(bs58.decode(pump.data));
  const v2Data = Buffer.alloc(24);
  Buffer.from('5df6823ce7e940b2', 'hex').copy(v2Data);
  oldData.copy(v2Data, 8, 8, 24);
  pump.data = bs58.encode(v2Data);

  const baseMint = pump.accounts[3];
  const quoteMint = pump.accounts[4];

  pump.accounts.push(
    baseMint === WSOL_MINT ? SPL_TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID,
    quoteMint === WSOL_MINT ? SPL_TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID,
    ...Array(10).fill('11111111111111111111111111111111')
  );

  return tx;
}

test('V2 sell reconciles with declared token programs', () => {
  const tx = makeV2SellTx({
    baseMint: token,
    quoteMint: WSOL_MINT,
    baseIn: 500000n,
    inputTransfer: 500000n,
    output: 900000n,
    minimum: 800000n
  });

  const result = inspectPumpSwapV1(tx, wallet);

  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
  assert.equal(result.status, 'PUMPSWAP_V2_SELL_CANDIDATE');
  assert.equal(result.walletSide, 'SELL');
  assert.equal(result.assetMint, token);
  assert.equal(result.evidence.v2DeclaredTokenProgramsMatched, true);
});

test('V2 sell rejects incorrect base token program', () => {
  const tx = makeV2SellTx({
    baseMint: token,
    quoteMint: WSOL_MINT,
    baseIn: 500000n,
    inputTransfer: 500000n,
    output: 900000n,
    minimum: 800000n
  });

  const pump = tx.transaction.message.instructions.find(
    ix => ix.programId === PUMPSWAP_PROGRAM_ID
  );
  pump.accounts[9] = SPL_TOKEN_PROGRAM_ID;

  const result = inspectPumpSwapV1(tx, wallet);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});
