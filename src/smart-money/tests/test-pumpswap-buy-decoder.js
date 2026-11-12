import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';

import {
  inspectPumpSwapBuyExactQuoteIn,
  inspectPumpSwapV1,
  PUMPSWAP_PROGRAM_ID,
  WSOL_MINT,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID
} from '../pumpswap-decoder.js';

const wallet = '2D5SJZMesb8GNWADc5Qn8JH2Sp6CunTztoFTmUbHMRTM';
const pool = '9CgcxHEVPVRjftWPsdKWNqrJZqzaLznwMQGwPXzM7DU1';
const quoteMint = 'FLkc2syhZ5pwieZUAw4wVxCfeZZHPJmwVGxtwv7yRhWN';

const userBase = 'E93mRRdYieFWkQzsKdWHdgEe28MSewH9XVhjWa5zpSpT';
const userQuote = '7iz8HgzcTDLtx82uhSzhdzWpDfsq1h4gD5rFeYaFcMWz';
const poolBase = '393YwzP5GgVbd7SxSQsVwA6MPHbMHwVsZ5UuYmjPibyS';
const poolQuote = 'Grje3uodqi4LpKgZ6Wr4yFEJKHfR49NGtpnM2P1TpQm7';

const feeOne = '3YwEjEHiKN2KxnTjeVKy5keXDTE1uNtf11qGRtsK14Nq';
const feeTwo = 'FYFFRp1GB5xDrKH8WLgWawEG88sjnNBaZAiAyVJkpFsq';

const signatures = [
  '2yDbX8qAfB9bDbEqBuprwwACziQ3L3YL5rS43qk47WppT7NzqVqa7xdPZ518NEBYSkwmbAmHwjeYYt1oY2KgMso7',
  '3neoaBTHFm9HKi2qpAR4CWwSV7LzbxJDGPzK9zsmXeagbKQYnBnMKCVndxuLNtBwYxBYKjbFDcaJMVPc1YKBVy64'
];

function buyData(input, minimum, option = 1) {
  const bytes = Buffer.alloc(25);
  Buffer.from('c62e1552b4d9e870', 'hex').copy(bytes);
  bytes.writeBigUInt64LE(BigInt(input), 8);
  bytes.writeBigUInt64LE(BigInt(minimum), 16);
  bytes[24] = option;
  return bs58.encode(bytes);
}

function transfer({
  programId,
  source,
  destination,
  authority,
  mint,
  amount,
  decimals
}) {
  return {
    programId,
    parsed: {
      type: 'transferChecked',
      info: {
        source,
        destination,
        authority,
        mint,
        tokenAmount: {
          amount: String(amount),
          decimals
        }
      }
    }
  };
}

function makeRealBuyFixture(which, overrides = {}) {
  const first = which === 0;

  const evidence = first
    ? {
        signature: signatures[0],
        poolInput: '10113556833162',
        feeInput1: '2522083999',
        feeInput2: '2522083998',
        before: '18970642624965',
        after: '8852041623806',
        output: '7121560565',
        minimum: '6840522171'
      }
    : {
        signature: signatures[1],
        poolInput: '2898932256235',
        feeInput1: '722925750',
        feeInput2: '722925750',
        before: '9077500179718',
        after: '6177122071983',
        output: '1881476937',
        minimum: '1843800648'
      };

  const input = (
    BigInt(evidence.poolInput) +
    BigInt(evidence.feeInput1) +
    BigInt(evidence.feeInput2)
  ).toString();

  const keys = [
    { pubkey: wallet, signer: overrides.signer !== false, writable: true },
    pool,
    userBase,
    userQuote,
    poolBase,
    poolQuote,
    WSOL_MINT,
    quoteMint
  ];

  const ataProgram = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  const systemProgram = '11111111111111111111111111111111';

  const top = [
    {
      programId: ataProgram,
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
      programId: PUMPSWAP_PROGRAM_ID,
      accounts: [
        pool,
        wallet,
        'GlobalConfig111111111111111111111111111',
        WSOL_MINT,
        quoteMint,
        userBase,
        userQuote,
        poolBase,
        poolQuote
      ],
      data: buyData(input, evidence.minimum)
    },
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

  if (overrides.removeClose) top.pop();

  const ataInner = [
    {
      programId: systemProgram,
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
  ];

  const pumpInner = [
    transfer({
      programId: TOKEN_2022_PROGRAM_ID,
      source: userQuote,
      destination: poolQuote,
      authority: wallet,
      mint: quoteMint,
      amount: evidence.poolInput,
      decimals: 6
    }),
    transfer({
      programId: TOKEN_2022_PROGRAM_ID,
      source: userQuote,
      destination: feeOne,
      authority: wallet,
      mint: quoteMint,
      amount: evidence.feeInput1,
      decimals: 6
    }),
    transfer({
      programId: TOKEN_2022_PROGRAM_ID,
      source: userQuote,
      destination: feeTwo,
      authority: wallet,
      mint: quoteMint,
      amount: evidence.feeInput2,
      decimals: 6
    }),
    transfer({
      programId: SPL_TOKEN_PROGRAM_ID,
      source: poolBase,
      destination: userBase,
      authority: pool,
      mint: WSOL_MINT,
      amount: overrides.output ?? evidence.output,
      decimals: 9
    })
  ];

  if (overrides.badTransfer) {
    pumpInner[1].parsed.info.tokenAmount.amount = '1';
  }

  const tx = {
    transaction: {
      signatures: [evidence.signature],
      message: {
        accountKeys: keys,
        instructions: top
      }
    },
    meta: {
      err: overrides.failed
        ? { InstructionError: [1, 'Custom'] }
        : null,
      preTokenBalances: [{
        accountIndex: 3,
        owner: wallet,
        mint: quoteMint,
        programId: TOKEN_2022_PROGRAM_ID,
        uiTokenAmount: {
          amount: evidence.before,
          decimals: 6
        }
      }],
      postTokenBalances: [{
        accountIndex: 3,
        owner: wallet,
        mint: quoteMint,
        programId: TOKEN_2022_PROGRAM_ID,
        uiTokenAmount: {
          amount: overrides.badBalance
            ? evidence.after + '1'
            : evidence.after,
          decimals: 6
        }
      }],
      innerInstructions: [
        { index: 0, instructions: ataInner },
        { index: 1, instructions: pumpInner }
      ],
      preBalances: Array(keys.length).fill(0),
      postBalances: Array(keys.length).fill(0)
    }
  };

  return tx;
}

test('real PumpSwap BUY transaction 1 reconciles exactly', () => {
  const tx = makeRealBuyFixture(0);
  const result = inspectPumpSwapBuyExactQuoteIn(tx, wallet);

  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
  assert.equal(result.signature, signatures[0]);
  assert.equal(result.walletSide, 'SELL');
  assert.equal(result.spent.amountRaw, '10118601001159');
  assert.equal(result.received.amountRaw, '7121560565');
  assert.equal(result.minimumOutputMet, true);
  assert.equal(result.evidence.quoteInputTotalMatched, true);
  assert.equal(result.evidence.walletQuoteBalanceMatched, true);
  assert.equal(result.evidence.temporaryWsolReceiptLifecycleVerified, true);
});

test('real PumpSwap BUY transaction 2 reconciles exactly', () => {
  const tx = makeRealBuyFixture(1);
  const result = inspectPumpSwapBuyExactQuoteIn(tx, wallet);

  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
  assert.equal(result.signature, signatures[1]);
  assert.equal(result.spent.amountRaw, '2900378107735');
  assert.equal(result.received.amountRaw, '1881476937');
  assert.equal(result.minimumOutputMet, true);
});

test('dispatcher routes BUY exact quote input correctly', () => {
  const result = inspectPumpSwapV1(makeRealBuyFixture(0), wallet);

  assert.equal(result.status, 'PUMPSWAP_BUY_EXACT_QUOTE_IN_CANDIDATE');
  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
});

test('dispatcher routes the second real BUY correctly', () => {
  const result = inspectPumpSwapV1(makeRealBuyFixture(1), wallet);

  assert.equal(result.status, 'PUMPSWAP_BUY_EXACT_QUOTE_IN_CANDIDATE');
  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
});

test('rejects quote transfer total mismatch', () => {
  const result = inspectPumpSwapV1(
    makeRealBuyFixture(0, { badTransfer: true }),
    wallet
  );

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('rejects wallet quote balance mismatch', () => {
  const result = inspectPumpSwapBuyExactQuoteIn(
    makeRealBuyFixture(0, { badBalance: true }),
    wallet
  );

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('rejects missing temporary WSOL close instruction', () => {
  const result = inspectPumpSwapBuyExactQuoteIn(
    makeRealBuyFixture(0, { removeClose: true }),
    wallet
  );

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('rejects output below instruction minimum', () => {
  const result = inspectPumpSwapBuyExactQuoteIn(
    makeRealBuyFixture(0, { output: '1' }),
    wallet
  );

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('rejects missing wallet signer', () => {
  const result = inspectPumpSwapBuyExactQuoteIn(
    makeRealBuyFixture(0, { signer: false }),
    wallet
  );

  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('rejects failed transaction', () => {
  const result = inspectPumpSwapBuyExactQuoteIn(
    makeRealBuyFixture(0, { failed: true }),
    wallet
  );

  assert.equal(result.status, 'FAILED');
  assert.equal(result.candidate, false);
});


function makeV2BuyFixture(which, overrides = {}) {
  const tx = makeRealBuyFixture(which, overrides);
  const pump = tx.transaction.message.instructions.find(
    ix => ix.programId === PUMPSWAP_PROGRAM_ID
  );

  const v1 = Buffer.from(bs58.decode(pump.data));
  const v2 = Buffer.alloc(24);
  Buffer.from('c2ab1c46684d5b2f', 'hex').copy(v2);
  v1.copy(v2, 8, 8, 24);
  pump.data = bs58.encode(v2);

  pump.accounts.push(
    SPL_TOKEN_PROGRAM_ID,
    TOKEN_2022_PROGRAM_ID,
    '11111111111111111111111111111111',
    '11111111111111111111111111111111',
    '11111111111111111111111111111111',
    '11111111111111111111111111111111',
    '11111111111111111111111111111111',
    PUMPSWAP_PROGRAM_ID
  );

  if (overrides.badBaseProgram) {
    pump.accounts[9] = TOKEN_2022_PROGRAM_ID;
  }
  if (overrides.badQuoteProgram) {
    pump.accounts[10] = SPL_TOKEN_PROGRAM_ID;
  }
  if (overrides.badLength) {
    const malformed = Buffer.concat([
      v2,
      Buffer.from([0])
    ]);
    pump.data = bs58.encode(malformed);
  }

  return tx;
}

test('V2 buy reconciles with declared token programs', () => {
  const result = inspectPumpSwapV1(makeV2BuyFixture(0), wallet);

  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
  assert.equal(result.status, 'PUMPSWAP_BUY_EXACT_QUOTE_IN_V2_CANDIDATE');
  assert.equal(result.instruction.version, 2);
  assert.equal(result.instruction.instruction, 'buy_exact_quote_in_v2');
  assert.equal(result.evidence.v2DeclaredTokenProgramsMatched, true);
  assert.equal(result.spent.amountRaw, '10118601001159');
  assert.equal(result.received.amountRaw, '7121560565');
});

test('V2 buy rejects incorrect base token program', () => {
  const result = inspectPumpSwapV1(
    makeV2BuyFixture(0, { badBaseProgram: true }), wallet
  );
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('V2 buy rejects incorrect quote token program', () => {
  const result = inspectPumpSwapV1(
    makeV2BuyFixture(0, { badQuoteProgram: true }), wallet
  );
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(result.candidate, false);
});

test('V2 buy rejects incorrect 24-byte instruction layout', () => {
  const result = inspectPumpSwapV1(
    makeV2BuyFixture(0, { badLength: true }), wallet
  );
  assert.equal(result.status, 'PUMPSWAP_UNSUPPORTED_INSTRUCTION');
  assert.equal(result.candidate, false);
  assert.equal(result.verifiedTrade, false);
});
