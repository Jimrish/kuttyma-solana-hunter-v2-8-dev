import bs58 from 'bs58';

import {
  PUMPSWAP_PROGRAM_ID,
  WSOL_MINT,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID
} from '../pumpswap-decoder.js';

export const wallet = '7Na14BaHRCNGybpFZPdYGF5MQbtUzRVLJUAS4gx32nma';
export const signature =
  '53bA3SiCYQti62qjMcEfDqpBMuqQUmzyU93AaQcbs7SvtKGiKYvUSvugXL2yupNjkRZmf4JHh4sBchy4SYWJhJuq';

const pool = '3xXQB4NqKav3mQLYMWEimGEKNaScS5BAD25JHvs5PiBz';
const token = '5WHtBSWa4ToMqMTaY4qhKUnQcnE8W7NztwZQVcYj9R92';

const userBase = 'UserBaseAccount111111111111111111111111111';
const userQuote = 'UserQuoteAccount11111111111111111111111111';
const poolBase = 'PoolBaseAccount111111111111111111111111111';
const poolQuote = 'PoolQuoteAccount111111111111111111111111';

function buyData({
  input = 10000n,
  minimum = 1100n,
  flag = 1
} = {}) {
  const bytes = Buffer.alloc(25);
  Buffer.from('c62e1552b4d9e870', 'hex').copy(bytes);
  bytes.writeBigUInt64LE(input, 8);
  bytes.writeBigUInt64LE(minimum, 16);
  bytes[24] = flag;
  return bs58.encode(bytes);
}

function tokenBalance(accountIndex, amount) {
  return {
    accountIndex,
    owner: wallet,
    mint: token,
    programId: TOKEN_2022_PROGRAM_ID,
    uiTokenAmount: {
      amount: String(amount),
      decimals: 6,
      uiAmountString: String(amount)
    }
  };
}

export function makeTx({
  poolInput = 9000n,
  fee1 = 500n,
  fee2 = 500n,
  quoteDecrease = 10000n,
  output = 1200n,
  minimum = 1100n,
  includeOutput = true,
  includeClose = true,
  includeInitialization = true,
  wsolPostBalance = 0,
  flag = 1,
  err = null,
  signer = true
} = {}) {
  const keys = [
    { pubkey: wallet, signer, writable: true },
    pool,
    userBase,
    userQuote,
    poolBase,
    poolQuote,
    WSOL_MINT,
    token
  ];

  const pump = {
    programId: PUMPSWAP_PROGRAM_ID,
    accounts: [
      pool,
      wallet,
      'GlobalConfig111111111111111111111111111',
      WSOL_MINT,
      token,
      userBase,
      userQuote,
      poolBase,
      poolQuote
    ],
    data: buyData({ input: 10000n, minimum, flag })
  };

  const top = [
    { programId: '11111111111111111111111111111111' },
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
    pump
  ];

  if (includeClose) {
    top.push({
      programId: SPL_TOKEN_PROGRAM_ID,
      parsed: {
        type: 'closeAccount',
        info: {
          account: userBase,
          destination: wallet,
          owner: wallet
        }
      }
    });
  }

  const ataInner = [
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
        type: 'initializeImmutableOwner',
        info: { account: userBase }
      }
    }
  ];

  if (includeInitialization) {
    ataInner.push({
      programId: SPL_TOKEN_PROGRAM_ID,
      parsed: {
        type: 'initializeAccount3',
        info: {
          account: userBase,
          mint: WSOL_MINT,
          owner: wallet
        }
      }
    });
  }

  const pumpInner = [
    {
      programId: SPL_TOKEN_PROGRAM_ID,
      parsed: {
        type: 'transferChecked',
        info: {
          source: poolBase,
          destination: userBase,
          authority: pool,
          mint: WSOL_MINT,
          tokenAmount: {
            amount: String(output),
            decimals: 9
          }
        }
      }
    },
    ...[
      [poolQuote, poolInput],
      ['FeeDestination11111111111111111111111111', fee1],
      ['FeeDestination22222222222222222222222222', fee2]
    ].map(([destination, amount]) => ({
      programId: TOKEN_2022_PROGRAM_ID,
      parsed: {
        type: 'transferChecked',
        info: {
          source: userQuote,
          destination,
          authority: wallet,
          mint: token,
          tokenAmount: {
            amount: String(amount),
            decimals: 6
          }
        }
      }
    }))
  ];

  if (!includeOutput) pumpInner.shift();

  const preBalances = Array(keys.length).fill(0);
  const postBalances = Array(keys.length).fill(0);
  postBalances[2] = wsolPostBalance;

  return {
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: keys,
        instructions: top
      }
    },
    meta: {
      err,
      preTokenBalances: [tokenBalance(3, 20000n)],
      postTokenBalances: [
        tokenBalance(3, 20000n - quoteDecrease)
      ],
      innerInstructions: [
        { index: 1, instructions: ataInner },
        { index: 2, instructions: pumpInner }
      ],
      preBalances,
      postBalances
    }
  };
}
