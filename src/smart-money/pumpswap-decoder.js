import bs58 from 'bs58';
import { isValidTransactionSignature } from '../signature-validator.js';

export const PUMPSWAP_PROGRAM_ID =
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';

export const WSOL_MINT =
  'So11111111111111111111111111111111111111112';

export const SPL_TOKEN_PROGRAM_ID =
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

export const TOKEN_2022_PROGRAM_ID =
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const ALLOWED_TOKEN_PROGRAMS = new Set([
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID
]);

const SELL_V1_DISCRIMINATOR = '33e685a4017f83ad';
const SELL_V2_DISCRIMINATOR = '5df6823ce7e940b2';
const BUY_V2_DISCRIMINATOR = 'c2ab1c46684d5b2f';

function keyString(value) {
  if (typeof value === 'string') return value;

  return value?.pubkey?.toBase58?.() ||
    value?.pubkey ||
    value?.toBase58?.() ||
    null;
}

function getKeys(tx) {
  return (tx.transaction.message.accountKeys || [])
    .map(keyString);
}

function getProgramId(ix, keys) {
  return keyString(ix.programId) ??
    (Number.isInteger(ix.programIdIndex)
      ? keys[ix.programIdIndex]
      : null);
}

function resolveAccount(value, keys) {
  if (typeof value === 'string') return value;
  if (Number.isInteger(value)) return keys[value] ?? null;
  return keyString(value);
}

function incomplete(reason) {
  return {
    status: 'INCOMPLETE',
    reason,
    candidate: false,
    verifiedTrade: false
  };
}

function decodeSellV1(data) {
  if (typeof data !== 'string') return null;

  try {
    const bytes = Buffer.from(bs58.decode(data));

    if (
      bytes.length !== 24 ||
      bytes.subarray(0, 8).toString('hex') !==
        SELL_V1_DISCRIMINATOR
    ) return null;

    return {
      instruction: 'sell',
      version: 1,
      baseAmountInRaw: bytes.readBigUInt64LE(8).toString(),
      minQuoteAmountOutRaw: bytes.readBigUInt64LE(16).toString()
    };
  } catch {
    return null;
  }
}

function getParentInstructions(tx, parentIndex) {
  const group = (tx.meta.innerInstructions || [])
    .find(item => item.index === parentIndex);

  return group?.instructions || [];
}

function transferChecked(ix, keys) {
  if (ix?.parsed?.type !== 'transferChecked') return null;

  const programId = getProgramId(ix, keys);

  // Never accept a parsed token transfer without a recognized,
  // explicitly identified SPL Token program.
  if (!ALLOWED_TOKEN_PROGRAMS.has(programId)) return null;

  const info = ix.parsed.info;
  const amount = info?.tokenAmount?.amount;
  const decimals = info?.tokenAmount?.decimals;

  if (
    typeof amount !== 'string' ||
    !/^\d+$/.test(amount) ||
    !Number.isInteger(decimals) ||
    !info?.source ||
    !info?.destination ||
    !info?.authority ||
    !info?.mint
  ) return null;

  return {
    programId,
    source: info.source,
    destination: info.destination,
    authority: info.authority,
    mint: info.mint,
    amountRaw: amount,
    decimals
  };
}

function tokenProgramForAccount(tx, keys, account, mint, inner) {
  const accountIndex = keys.indexOf(account);
  if (accountIndex < 0) return null;

  const discovered = new Set();

  for (const item of [
    ...(tx.meta.preTokenBalances || []),
    ...(tx.meta.postTokenBalances || [])
  ]) {
    if (
      item.accountIndex === accountIndex &&
      item.mint === mint &&
      ALLOWED_TOKEN_PROGRAMS.has(item.programId)
    ) {
      discovered.add(item.programId);
    }
  }

  // Check account initialization evidence for newly created accounts.
  for (const ix of inner) {
    const info = ix?.parsed?.info;
    const type = ix?.parsed?.type;
    const programId = getProgramId(ix, keys);

    if (
      ['initializeAccount', 'initializeAccount2',
        'initializeAccount3'].includes(type) &&
      info?.account === account &&
      info?.mint === mint &&
      ALLOWED_TOKEN_PROGRAMS.has(programId)
    ) {
      discovered.add(programId);
    }

    if (
      type === 'createAccount' &&
      info?.newAccount === account &&
      ALLOWED_TOKEN_PROGRAMS.has(info?.owner)
    ) {
      discovered.add(info.owner);
    }
  }

  if (discovered.size !== 1) return null;
  return [...discovered][0];
}

function tokenAccountDelta({
  tx,
  keys,
  account,
  wallet,
  mint,
  inner
}) {
  const accountIndex = keys.indexOf(account);

  if (accountIndex < 0) return null;

  const pre = tx.meta.preTokenBalances || [];
  const post = tx.meta.postTokenBalances || [];

  const before = pre.filter(
    item => item.accountIndex === accountIndex
  );

  const after = post.filter(
    item => item.accountIndex === accountIndex
  );

  if (before.length > 1 || after.length !== 1) return null;

  const b = before[0];
  const a = after[0];

  if (
    a.owner !== wallet ||
    a.mint !== mint ||
    !/^\d+$/.test(a.uiTokenAmount?.amount ?? '')
  ) return null;

  let beforeRaw = 0n;

  if (b) {
    if (
      b.owner !== wallet ||
      b.mint !== mint ||
      b.uiTokenAmount?.decimals !== a.uiTokenAmount?.decimals ||
      !/^\d+$/.test(b.uiTokenAmount?.amount ?? '')
    ) return null;

    beforeRaw = BigInt(b.uiTokenAmount.amount);
  } else {
    // A missing pre-balance is accepted only for an account
    // initialized for this wallet and mint in this instruction.
    const initialized = inner.some(ix => {
      const info = ix?.parsed?.info;

      return (
        ['initializeAccount', 'initializeAccount2',
          'initializeAccount3'].includes(ix?.parsed?.type) &&
        info?.account === account &&
        info?.mint === mint &&
        info?.owner === wallet
      );
    });

    if (!initialized) return null;
  }

  const afterRaw = BigInt(a.uiTokenAmount.amount);

  return {
    accountIndex,
    decimals: a.uiTokenAmount.decimals,
    beforeRaw: beforeRaw.toString(),
    afterRaw: afterRaw.toString(),
    changeRaw: (afterRaw - beforeRaw).toString()
  };
}


const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
const ASSOCIATED_TOKEN_PROGRAM_ID =
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

function validateTemporaryWsolLifecycle({
  tx,
  keys,
  wallet,
  account,
  amountRaw,
  pumpIndex
}) {
  const top = tx.transaction.message.instructions || [];
  const groups = tx.meta.innerInstructions || [];

  const matching = (list, programId, type, predicate) =>
    list.map((ix, index) => ({ ix, index }))
      .filter(({ ix }) =>
        getProgramId(ix, keys) === programId &&
        ix?.parsed?.type === type &&
        predicate(ix.parsed.info || {})
      );

  const ata = matching(
    top,
    ASSOCIATED_TOKEN_PROGRAM_ID,
    'createIdempotent',
    info =>
      info.account === account &&
      info.mint === WSOL_MINT &&
      info.wallet === wallet &&
      info.source === wallet &&
      info.tokenProgram === SPL_TOKEN_PROGRAM_ID
  );

  const funding = matching(
    top,
    SYSTEM_PROGRAM_ID,
    'transfer',
    info =>
      info.source === wallet &&
      info.destination === account
  );

  const sync = matching(
    top,
    SPL_TOKEN_PROGRAM_ID,
    'syncNative',
    info => info.account === account
  );

  const close = matching(
    top,
    SPL_TOKEN_PROGRAM_ID,
    'closeAccount',
    info =>
      info.account === account &&
      info.destination === wallet &&
      info.owner === wallet
  );

  if (
    ata.length !== 1 ||
    funding.length !== 1 ||
    sync.length !== 1 ||
    close.length !== 1
  ) return false;

  const ataIndex = ata[0].index;
  const fundingIndex = funding[0].index;
  const syncIndex = sync[0].index;
  const closeIndex = close[0].index;

  if (
    !(ataIndex < fundingIndex &&
      fundingIndex < syncIndex &&
      syncIndex < pumpIndex &&
      pumpIndex < closeIndex)
  ) return false;

  const lamports = funding[0].ix.parsed.info.lamports;

  if (
    !/^\d+$/.test(String(lamports)) ||
    BigInt(lamports) !== BigInt(amountRaw)
  ) return false;

  const ataGroup = groups.filter(group => group.index === ataIndex);

  if (ataGroup.length !== 1) return false;

  const accountInstructions = ataGroup[0].instructions || [];

  const creations = matching(
    accountInstructions,
    SYSTEM_PROGRAM_ID,
    'createAccount',
    info =>
      info.newAccount === account &&
      info.source === wallet &&
      info.owner === SPL_TOKEN_PROGRAM_ID
  );

  const initializations = matching(
    accountInstructions,
    SPL_TOKEN_PROGRAM_ID,
    'initializeAccount3',
    info =>
      info.account === account &&
      info.mint === WSOL_MINT &&
      info.owner === wallet
  );

  if (creations.length !== 1 || initializations.length !== 1) {
    return false;
  }

  const creation = creations[0].ix.parsed.info;

  if (
    !/^\d+$/.test(String(creation.lamports)) ||
    BigInt(creation.lamports) <= 0n ||
    (creation.space !== undefined && creation.space !== 165)
  ) return false;

  // Ensure account creation and initialization precede the PumpSwap call.
  const pumpGroup = groups.filter(group => group.index === pumpIndex);

  if (pumpGroup.length !== 1) return false;

  const pumpInstructions = pumpGroup[0].instructions || [];

  const wsolTransfers = pumpInstructions.filter(ix => {
    const info = ix?.parsed?.info;

    return (
      ix?.parsed?.type === 'transferChecked' &&
      info?.source === account &&
      info?.mint === WSOL_MINT
    );
  });

  if (
    wsolTransfers.length !== 1 ||
    getProgramId(wsolTransfers[0], keys) !== SPL_TOKEN_PROGRAM_ID
  ) return false;

  // A temporary WSOL account created and closed in this transaction
  // must have zero native lamports both before and after execution.
  const accountIndex = keys.indexOf(account);
  const preBalances = tx.meta.preBalances;
  const postBalances = tx.meta.postBalances;

  if (
    accountIndex < 0 ||
    !Array.isArray(preBalances) ||
    !Array.isArray(postBalances) ||
    preBalances.length !== keys.length ||
    postBalances.length !== keys.length ||
    preBalances[accountIndex] !== 0 ||
    postBalances[accountIndex] !== 0
  ) return false;

  return true;
}

export function inspectPumpSwapV1Sell(tx, walletAddress, decodedOverride = null) {
  if (!walletAddress) return incomplete('Wallet address missing');

  if (!tx?.transaction?.message || !tx?.meta) {
    return incomplete('Transaction metadata missing');
  }

  if (tx.meta.err === undefined) {
    return incomplete('Execution status missing');
  }

  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      reason: 'Transaction execution failed',
      candidate: false,
      verifiedTrade: false
    };
  }

  const signature = tx.transaction.signatures?.[0];

  if (!isValidTransactionSignature(signature)) {
    return incomplete('Invalid transaction signature');
  }

  const keys = getKeys(tx);

  if (!keys.length || keys.some(key => !key)) {
    return incomplete('Invalid transaction account keys');
  }

  const walletKey = (tx.transaction.message.accountKeys || [])
    .find(key => keyString(key) === walletAddress);

  if (!walletKey) return incomplete('Wallet not in transaction');

  if (walletKey.signer !== true) {
    return incomplete('Wallet signer evidence missing');
  }

  const top = tx.transaction.message.instructions || [];

  const pumpInstructions = top
    .map((ix, index) => ({
      ix,
      index,
      programId: getProgramId(ix, keys)
    }))
    .filter(item => item.programId === PUMPSWAP_PROGRAM_ID);

  if (!pumpInstructions.length) {
    return {
      status: 'NO_PUMPSWAP_INSTRUCTION',
      candidate: false,
      verifiedTrade: false
    };
  }

  if (pumpInstructions.length !== 1) {
    return incomplete('Multiple PumpSwap instructions are ambiguous');
  }

  const record = pumpInstructions[0];
  const decoded = decodedOverride || decodeSellV1(record.ix.data);

  if (!decoded) {
    return {
      status: 'PUMPSWAP_UNSUPPORTED_INSTRUCTION',
      reason: 'Instruction is not a supported V1 sell',
      candidate: false,
      verifiedTrade: false
    };
  }

  const accounts = (record.ix.accounts || [])
    .map(account => resolveAccount(account, keys));

  if (accounts.length < 9 || accounts.some(x => !x)) {
    return incomplete('PumpSwap account mapping incomplete');
  }

  const [
    pool,
    user,
    ,
    baseMint,
    quoteMint,
    userBaseAccount,
    userQuoteAccount,
    poolBaseAccount,
    poolQuoteAccount
  ] = accounts;

  if (user !== walletAddress) {
    return incomplete('PumpSwap user account does not match wallet');
  }

  if (
    !baseMint ||
    !quoteMint ||
    baseMint === quoteMint ||
    !userBaseAccount ||
    !userQuoteAccount
  ) return incomplete('Invalid PumpSwap mint/account mapping');

  const inner = getParentInstructions(tx, record.index);
  const allInner = (tx.meta.innerInstructions || [])
    .flatMap(group => group.instructions || []);

  // WSOL has a canonical SPL Token program. Other mints must have
  // independently identifiable account/program evidence.
  const baseTokenProgram = baseMint === WSOL_MINT
    ? SPL_TOKEN_PROGRAM_ID
    : tokenProgramForAccount(
        tx, keys, userBaseAccount, baseMint, allInner
      );

  const quoteTokenProgram = quoteMint === WSOL_MINT
    ? SPL_TOKEN_PROGRAM_ID
    : tokenProgramForAccount(
        tx, keys, userQuoteAccount, quoteMint, allInner
      );

  if (!baseTokenProgram || !quoteTokenProgram) {
    return incomplete(
      'Token program identity cannot be independently established'
    );
  }

  const transfers = inner
    .map(ix => transferChecked(ix, keys))
    .filter(Boolean);

  const baseInputs = transfers.filter(item =>
    item.source === userBaseAccount &&
    item.destination === poolBaseAccount &&
    item.authority === walletAddress &&
    item.mint === baseMint &&
    item.programId === baseTokenProgram &&
    item.amountRaw === decoded.baseAmountInRaw
  );

  if (baseInputs.length !== 1) {
    return incomplete(
      'Wallet base-token input does not match decoded instruction'
    );
  }

  let baseInputBalanceMatched = null;
  let temporaryWsolLifecycleVerified = false;

  if (baseMint === WSOL_MINT) {
    temporaryWsolLifecycleVerified =
      validateTemporaryWsolLifecycle({
        tx,
        keys,
        wallet: walletAddress,
        account: userBaseAccount,
        amountRaw: decoded.baseAmountInRaw,
        pumpIndex: record.index
      });

    if (!temporaryWsolLifecycleVerified) {
      return incomplete(
        'Temporary WSOL creation, funding, synchronization, transfer or closure did not reconcile'
      );
    }
  } else {
    const inputDelta = tokenAccountDelta({
      tx,
      keys,
      account: userBaseAccount,
      wallet: walletAddress,
      mint: baseMint,
      inner: allInner
    });

    if (!inputDelta) {
      return incomplete('Wallet base-token balance change unavailable');
    }

    if (
      BigInt(inputDelta.changeRaw) !==
      -BigInt(decoded.baseAmountInRaw)
    ) {
      return incomplete(
        'Wallet base-token balance does not match swap input'
      );
    }

    baseInputBalanceMatched = true;
  }

  const quoteOutputs = transfers.filter(item =>
    item.source === poolQuoteAccount &&
    item.destination === userQuoteAccount &&
    item.authority === pool &&
    item.mint === quoteMint &&
    item.programId === quoteTokenProgram &&
    BigInt(item.amountRaw) > 0n
  );

  if (quoteOutputs.length !== 1) {
    return incomplete(
      'Unique pool-to-wallet quote-token output not established'
    );
  }

  const output = quoteOutputs[0];

  const delta = tokenAccountDelta({
    tx,
    keys,
    account: userQuoteAccount,
    wallet: walletAddress,
    mint: quoteMint,
    inner: allInner
  });

  if (!delta) {
    return incomplete('Wallet quote-token balance change unavailable');
  }

  if (BigInt(delta.changeRaw) !== BigInt(output.amountRaw)) {
    return incomplete(
      'Wallet quote-token balance does not match pool transfer'
    );
  }

  if (
    BigInt(output.amountRaw) <
    BigInt(decoded.minQuoteAmountOutRaw)
  ) {
    return incomplete('Actual output is below instruction minimum');
  }

  let walletSide = 'UNKNOWN';
  let assetMint = null;

  if (baseMint === WSOL_MINT) {
    walletSide = 'BUY';
    assetMint = quoteMint;
  } else if (quoteMint === WSOL_MINT) {
    walletSide = 'SELL';
    assetMint = baseMint;
  } else {
    return incomplete('Non-WSOL pool requires separate valuation logic');
  }

  const otherPoolDistributions = transfers
    .filter(item =>
      item.source === poolQuoteAccount &&
      item.mint === quoteMint &&
      item.destination !== userQuoteAccount
    )
    .map(item => ({
      destination: item.destination,
      amountRaw: item.amountRaw,
      decimals: item.decimals
    }));

  return {
    status: 'PUMPSWAP_V1_SELL_CANDIDATE',
    reason: 'Decoded sell instruction and wallet-side token movements reconciled',
    candidate: true,
    verifiedTrade: false,
    instructionIndex: record.index,
    signature,
    walletAddress,
    pool,
    instruction: decoded,
    baseMint,
    quoteMint,
    walletSide,
    assetMint,
    spent: {
      mint: baseMint,
      amountRaw: decoded.baseAmountInRaw,
      decimals: baseInputs[0].decimals
    },
    received: {
      mint: quoteMint,
      amountRaw: output.amountRaw,
      decimals: output.decimals
    },
    minimumOutputMet: true,
    poolQuoteDistributions: otherPoolDistributions,
    evidence: {
      baseInputTransferMatched: true,
      quoteOutputTransferMatched: true,
      walletQuoteBalanceMatched: true,
      baseTokenProgramMatched: true,
      quoteTokenProgramMatched: true,
      baseInputBalanceMatched,
      temporaryWsolLifecycleVerified,
      historicalCoverageVerified: false,
      priceCoverageVerified: false
    }
  };
}

// PumpSwap buy_exact_quote_in (Anchor discriminator).
const BUY_EXACT_QUOTE_IN_DISCRIMINATOR = 'c62e1552b4d9e870';

function decodeBuyExactQuoteIn(data) {
  if (typeof data !== 'string') return null;

  try {
    const bytes = Buffer.from(bs58.decode(data));

    if (
      bytes.length !== 25 ||
      bytes.subarray(0, 8).toString('hex') !==
        BUY_EXACT_QUOTE_IN_DISCRIMINATOR ||
      ![0, 1, 2].includes(bytes[24])
    ) return null;

    return {
      instruction: 'buy_exact_quote_in',
      version: 1,
      spendableQuoteInRaw: bytes.readBigUInt64LE(8).toString(),
      minBaseAmountOutRaw: bytes.readBigUInt64LE(16).toString(),
      trackVolumeOptionRaw: bytes[24]
    };
  } catch {
    return null;
  }
}

/**
 * Validate a temporary WSOL account receiving WSOL from PumpSwap.
 * This is deliberately separate from the existing WSOL input validator.
 */
function validateTemporaryWsolReceiptLifecycle({
  tx,
  keys,
  wallet,
  account,
  pool,
  poolBaseAccount,
  amountRaw,
  pumpIndex
}) {
  const top = tx.transaction.message.instructions || [];
  const groups = tx.meta.innerInstructions || [];

  const matching = (list, programId, type, predicate) =>
    list.map((ix, index) => ({ ix, index }))
      .filter(({ ix }) =>
        getProgramId(ix, keys) === programId &&
        ix?.parsed?.type === type &&
        predicate(ix.parsed.info || {})
      );

  const ata = matching(
    top,
    ASSOCIATED_TOKEN_PROGRAM_ID,
    'createIdempotent',
    info =>
      info.account === account &&
      info.mint === WSOL_MINT &&
      info.wallet === wallet &&
      info.source === wallet &&
      info.tokenProgram === SPL_TOKEN_PROGRAM_ID
  );

  const close = matching(
    top,
    SPL_TOKEN_PROGRAM_ID,
    'closeAccount',
    info =>
      info.account === account &&
      info.destination === wallet &&
      info.owner === wallet
  );

  if (ata.length !== 1 || close.length !== 1) return false;

  const ataIndex = ata[0].index;
  const closeIndex = close[0].index;

  if (!(ataIndex < pumpIndex && pumpIndex < closeIndex)) {
    return false;
  }

  const ataGroups = groups.filter(group => group.index === ataIndex);
  if (ataGroups.length !== 1) return false;

  const accountInstructions = ataGroups[0].instructions || [];

  const creations = matching(
    accountInstructions,
    SYSTEM_PROGRAM_ID,
    'createAccount',
    info =>
      info.newAccount === account &&
      info.source === wallet &&
      info.owner === SPL_TOKEN_PROGRAM_ID
  );

  const initializations = matching(
    accountInstructions,
    SPL_TOKEN_PROGRAM_ID,
    'initializeAccount3',
    info =>
      info.account === account &&
      info.mint === WSOL_MINT &&
      info.owner === wallet
  );

  if (creations.length !== 1 || initializations.length !== 1) {
    return false;
  }

  const creation = creations[0].ix.parsed.info;

  if (
    !/^\d+$/.test(String(creation.lamports)) ||
    BigInt(creation.lamports) <= 0n ||
    (creation.space !== undefined && creation.space !== 165)
  ) return false;

  const pumpGroups = groups.filter(group => group.index === pumpIndex);
  if (pumpGroups.length !== 1) return false;

  const receiptTransfers = (pumpGroups[0].instructions || [])
    .map(ix => transferChecked(ix, keys))
    .filter(item =>
      item &&
      item.source === poolBaseAccount &&
      item.destination === account &&
      item.authority === pool &&
      item.mint === WSOL_MINT &&
      item.programId === SPL_TOKEN_PROGRAM_ID
    );

  if (
    receiptTransfers.length !== 1 ||
    receiptTransfers[0].amountRaw !== amountRaw
  ) return false;

  const accountIndex = keys.indexOf(account);
  const preBalances = tx.meta.preBalances;
  const postBalances = tx.meta.postBalances;

  if (
    accountIndex < 0 ||
    !Array.isArray(preBalances) ||
    !Array.isArray(postBalances) ||
    preBalances.length !== keys.length ||
    postBalances.length !== keys.length ||
    preBalances[accountIndex] !== 0 ||
    postBalances[accountIndex] !== 0
  ) return false;

  return true;
}

/**
 * Strict decoder for the observed buy_exact_quote_in direction:
 * non-WSOL quote token spent, WSOL base token received.
 *
 * The opposite WSOL-input direction is intentionally not accepted yet.
 */
export function inspectPumpSwapBuyExactQuoteIn(tx, walletAddress, decodedOverride = null) {
  if (!walletAddress) return incomplete('Wallet address missing');

  if (!tx?.transaction?.message || !tx?.meta) {
    return incomplete('Transaction metadata missing');
  }

  if (tx.meta.err === undefined) {
    return incomplete('Execution status missing');
  }

  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      reason: 'Transaction execution failed',
      candidate: false,
      verifiedTrade: false
    };
  }

  const signature = tx.transaction.signatures?.[0];

  if (!isValidTransactionSignature(signature)) {
    return incomplete('Invalid transaction signature');
  }

  const keys = getKeys(tx);

  if (!keys.length || keys.some(key => !key)) {
    return incomplete('Invalid transaction account keys');
  }

  const walletKey = (tx.transaction.message.accountKeys || [])
    .find(key => keyString(key) === walletAddress);

  if (!walletKey || walletKey.signer !== true) {
    return incomplete('Wallet signer evidence missing');
  }

  const top = tx.transaction.message.instructions || [];

  const pumpInstructions = top
    .map((ix, index) => ({
      ix,
      index,
      programId: getProgramId(ix, keys)
    }))
    .filter(item => item.programId === PUMPSWAP_PROGRAM_ID);

  if (pumpInstructions.length !== 1) {
    return incomplete(
      pumpInstructions.length
        ? 'Multiple PumpSwap instructions are ambiguous'
        : 'PumpSwap instruction missing'
    );
  }

  const record = pumpInstructions[0];
  const decoded = decodedOverride || decodeBuyExactQuoteIn(record.ix.data);

  if (!decoded) {
    return {
      status: 'PUMPSWAP_UNSUPPORTED_INSTRUCTION',
      reason: 'Unsupported buy_exact_quote_in data or option encoding',
      candidate: false,
      verifiedTrade: false
    };
  }

  const accounts = (record.ix.accounts || [])
    .map(account => resolveAccount(account, keys));

  if (accounts.length < 9 || accounts.some(x => !x)) {
    return incomplete('PumpSwap account mapping incomplete');
  }

  const [
    pool,
    user,
    ,
    baseMint,
    quoteMint,
    userBaseAccount,
    userQuoteAccount,
    poolBaseAccount,
    poolQuoteAccount
  ] = accounts;

  if (user !== walletAddress) {
    return incomplete('PumpSwap user account does not match wallet');
  }

  if (
    !baseMint ||
    !quoteMint ||
    baseMint === quoteMint ||
    !userBaseAccount ||
    !userQuoteAccount
  ) return incomplete('Invalid PumpSwap mint/account mapping');

  // Only the observed WSOL-output / non-WSOL-input direction
  // is supported by this first implementation.
  if (baseMint !== WSOL_MINT || quoteMint === WSOL_MINT) {
    return incomplete(
      'WSOL-input or non-WSOL-output lifecycle has not been validated'
    );
  }

  const inner = getParentInstructions(tx, record.index);
  const allInner = (tx.meta.innerInstructions || [])
    .flatMap(group => group.instructions || []);

  const quoteTokenProgram = tokenProgramForAccount(
    tx, keys, userQuoteAccount, quoteMint, allInner
  );

  if (!quoteTokenProgram) {
    return incomplete(
      'Quote-token program identity cannot be independently established'
    );
  }

  const transfers = inner
    .map(ix => transferChecked(ix, keys))
    .filter(Boolean);

  // The instruction's quote input may be split across the pool
  // and fee destinations. Reconcile every wallet-authorized
  // transfer from the user's quote account.
  const quoteInputs = transfers.filter(item =>
    item.source === userQuoteAccount &&
    item.authority === walletAddress &&
    item.mint === quoteMint &&
    item.programId === quoteTokenProgram &&
    BigInt(item.amountRaw) > 0n
  );

  if (!quoteInputs.length) {
    return incomplete('Wallet quote-token input transfers unavailable');
  }

  const totalQuoteInput = quoteInputs.reduce(
    (sum, item) => sum + BigInt(item.amountRaw),
    0n
  );

  if (totalQuoteInput !== BigInt(decoded.spendableQuoteInRaw)) {
    return incomplete(
      'Wallet quote-token transfers do not reconcile to instruction input'
    );
  }

  const poolInputs = quoteInputs.filter(
    item => item.destination === poolQuoteAccount
  );

  if (poolInputs.length !== 1) {
    return incomplete('Unique pool quote-token input not established');
  }

  if (quoteInputs.some(item =>
    item.decimals !== poolInputs[0].decimals
  )) {
    return incomplete('Quote-token transfer decimals disagree');
  }

  const quoteDelta = tokenAccountDelta({
    tx,
    keys,
    account: userQuoteAccount,
    wallet: walletAddress,
    mint: quoteMint,
    inner: allInner
  });

  if (!quoteDelta) {
    return incomplete('Wallet quote-token balance change unavailable');
  }

  if (
    BigInt(quoteDelta.changeRaw) !==
    -BigInt(decoded.spendableQuoteInRaw)
  ) {
    return incomplete(
      'Wallet quote-token balance does not match total instruction input'
    );
  }

  const baseOutputs = transfers.filter(item =>
    item.source === poolBaseAccount &&
    item.destination === userBaseAccount &&
    item.authority === pool &&
    item.mint === WSOL_MINT &&
    item.programId === SPL_TOKEN_PROGRAM_ID &&
    BigInt(item.amountRaw) > 0n
  );

  if (baseOutputs.length !== 1) {
    return incomplete('Unique pool-to-wallet WSOL output not established');
  }

  const output = baseOutputs[0];

  if (BigInt(output.amountRaw) < BigInt(decoded.minBaseAmountOutRaw)) {
    return incomplete('Actual WSOL output is below instruction minimum');
  }

  const temporaryWsolLifecycleVerified =
    validateTemporaryWsolReceiptLifecycle({
      tx,
      keys,
      wallet: walletAddress,
      account: userBaseAccount,
      pool,
      poolBaseAccount,
      amountRaw: output.amountRaw,
      pumpIndex: record.index
    });

  if (!temporaryWsolLifecycleVerified) {
    return incomplete(
      'Temporary WSOL receipt, initialization, transfer or closure did not reconcile'
    );
  }

  const feeDistributions = quoteInputs
    .filter(item => item.destination !== poolQuoteAccount)
    .map(item => ({
      destination: item.destination,
      amountRaw: item.amountRaw,
      decimals: item.decimals
    }));

  return {
    status: 'PUMPSWAP_BUY_EXACT_QUOTE_IN_CANDIDATE',
    reason: 'Quote-token input, fee distributions and temporary WSOL output reconciled',
    candidate: true,
    verifiedTrade: false,
    instructionIndex: record.index,
    signature,
    walletAddress,
    pool,
    instruction: decoded,
    baseMint,
    quoteMint,
    walletSide: 'SELL',
    assetMint: quoteMint,
    spent: {
      mint: quoteMint,
      amountRaw: decoded.spendableQuoteInRaw,
      decimals: quoteDelta.decimals
    },
    received: {
      mint: WSOL_MINT,
      amountRaw: output.amountRaw,
      decimals: output.decimals
    },
    minimumOutputMet: true,
    quoteFeeDistributions: feeDistributions,
    evidence: {
      quoteInputTransfersMatched: true,
      quoteInputTotalMatched: true,
      walletQuoteBalanceMatched: true,
      poolQuoteInputMatched: true,
      wsolOutputTransferMatched: true,
      temporaryWsolReceiptLifecycleVerified: true,
      quoteTokenProgramMatched: true,
      historicalCoverageVerified: false,
      priceCoverageVerified: false
    }
  };
}

/**
 * PumpSwap dispatcher used by the adapter.
 * The existing V1 SELL decoder remains unchanged.
 */

function decodePumpSwapV2Data(data, kind) {
  if (typeof data !== 'string') return null;

  try {
    const bytes = Buffer.from(bs58.decode(data));
    const expected = kind === 'sell'
      ? SELL_V2_DISCRIMINATOR
      : BUY_V2_DISCRIMINATOR;

    if (bytes.length !== 24 ||
        bytes.subarray(0, 8).toString('hex') !== expected) {
      return null;
    }

    if (kind === 'sell') {
      return {
        instruction: 'sell_v2',
        version: 2,
        baseAmountInRaw: bytes.readBigUInt64LE(8).toString(),
        minQuoteAmountOutRaw: bytes.readBigUInt64LE(16).toString()
      };
    }

    return {
      instruction: 'buy_exact_quote_in_v2',
      version: 2,
      spendableQuoteInRaw: bytes.readBigUInt64LE(8).toString(),
      minBaseAmountOutRaw: bytes.readBigUInt64LE(16).toString(),
      trackVolumeOptionRaw: null
    };
  } catch {
    return null;
  }
}

function inspectPumpSwapV2(tx, walletAddress, kind) {
  if (!walletAddress) return incomplete('Wallet address missing');
  if (!tx?.transaction?.message || !tx?.meta) {
    return incomplete('Transaction metadata missing');
  }
  if (tx.meta.err === undefined) {
    return incomplete('Execution status missing');
  }
  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      reason: 'Transaction execution failed',
      candidate: false,
      verifiedTrade: false
    };
  }

  const keys = getKeys(tx);
  if (!keys.length || keys.some(key => !key)) {
    return incomplete('Invalid transaction account keys');
  }

  const top = tx.transaction.message.instructions || [];
  const pump = top.map((ix, index) => ({
    ix,
    index,
    programId: getProgramId(ix, keys)
  })).filter(item => item.programId === PUMPSWAP_PROGRAM_ID);

  if (pump.length !== 1) {
    return incomplete(
      pump.length
        ? 'Multiple PumpSwap instructions are ambiguous'
        : 'PumpSwap instruction missing'
    );
  }

  const record = pump[0];
  const decoded = decodePumpSwapV2Data(record.ix.data, kind);
  if (!decoded) {
    return {
      status: 'PUMPSWAP_UNSUPPORTED_INSTRUCTION',
      reason: 'Invalid V2 discriminator or instruction data length',
      candidate: false,
      verifiedTrade: false
    };
  }

  const accounts = (record.ix.accounts || [])
    .map(account => resolveAccount(account, keys));

  const minimumAccounts = 17;
  if (accounts.length < minimumAccounts ||
      accounts.slice(0, 11).some(account => !account)) {
    return incomplete('V2 PumpSwap account mapping incomplete');
  }

  const [
    pool, user, , baseMint, quoteMint,
    userBaseAccount, userQuoteAccount,
    poolBaseAccount, poolQuoteAccount
  ] = accounts;

  if (user !== walletAddress) {
    return incomplete('PumpSwap user account does not match wallet');
  }
  if (!baseMint || !quoteMint || baseMint === quoteMint ||
      !userBaseAccount || !userQuoteAccount) {
    return incomplete('Invalid V2 mint/account mapping');
  }

  if (kind === 'buy' &&
      (baseMint !== WSOL_MINT || quoteMint === WSOL_MINT)) {
    return incomplete('V2 buy direction is not the validated WSOL-output direction');
  }

  const allInner = (tx.meta.innerInstructions || [])
    .flatMap(group => group.instructions || []);

  const baseTokenProgram = baseMint === WSOL_MINT
    ? SPL_TOKEN_PROGRAM_ID
    : tokenProgramForAccount(
        tx, keys, userBaseAccount, baseMint, allInner
      );

  const quoteTokenProgram = quoteMint === WSOL_MINT
    ? SPL_TOKEN_PROGRAM_ID
    : tokenProgramForAccount(
        tx, keys, userQuoteAccount, quoteMint, allInner
      );

  if (!baseTokenProgram || !quoteTokenProgram) {
    return incomplete('V2 token-program identity cannot be independently established');
  }

  if (accounts[9] !== baseTokenProgram ||
      accounts[10] !== quoteTokenProgram) {
    return incomplete('V2 declared token programs do not match transaction evidence');
  }

  const result = kind === 'sell'
    ? inspectPumpSwapV1Sell(tx, walletAddress, decoded)
    : inspectPumpSwapBuyExactQuoteIn(tx, walletAddress, decoded);

  if (result.candidate === true) {
    result.status = kind === 'sell'
      ? 'PUMPSWAP_V2_SELL_CANDIDATE'
      : 'PUMPSWAP_BUY_EXACT_QUOTE_IN_V2_CANDIDATE';

    result.instruction = decoded;
    result.evidence.v2DeclaredTokenProgramsMatched = true;
  }

  result.verifiedTrade = false;
  return result;
}

export function inspectPumpSwapV1(tx, walletAddress) {
  const keys = getKeys(tx);
  const instructions = tx?.transaction?.message?.instructions || [];
  const pump = instructions.filter(
    ix => getProgramId(ix, keys) === PUMPSWAP_PROGRAM_ID
  );

  if (pump.length === 0) {
    return inspectPumpSwapV1Sell(tx, walletAddress);
  }
  if (pump.length !== 1) {
    return incomplete('Multiple PumpSwap instructions are ambiguous');
  }

  let discriminator;
  try {
    if (typeof pump[0].data !== 'string') throw new Error('Missing data');
    discriminator = Buffer.from(bs58.decode(pump[0].data))
      .subarray(0, 8).toString('hex');
  } catch {
    return incomplete('Invalid PumpSwap instruction encoding');
  }

  switch (discriminator) {
    case SELL_V1_DISCRIMINATOR:
      return inspectPumpSwapV1Sell(tx, walletAddress);
    case BUY_EXACT_QUOTE_IN_DISCRIMINATOR:
      return inspectPumpSwapBuyExactQuoteIn(tx, walletAddress);
    case SELL_V2_DISCRIMINATOR:
      return inspectPumpSwapV2(tx, walletAddress, 'sell');
    case BUY_V2_DISCRIMINATOR:
      return inspectPumpSwapV2(tx, walletAddress, 'buy');
    default:
      return {
        status: 'PUMPSWAP_UNSUPPORTED_INSTRUCTION',
        reason: 'PumpSwap instruction discriminator is not supported',
        candidate: false,
        verifiedTrade: false
      };
  }
}
