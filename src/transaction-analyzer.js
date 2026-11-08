import { validateWalletAddress } from './helius-provider.js';
import { isValidTransactionSignature } from './signature-validator.js';

const incomplete = reason => ({
  status: 'INCOMPLETE',
  reason,
  verifiedTrade: false
});

function accountKeyString(key) {
  if (typeof key === 'string') return key;
  return key?.pubkey?.toBase58?.() || key?.pubkey || null;
}

function validRawAmount(value) {
  return typeof value === 'string' && /^[0-9]+$/.test(value);
}

function validLamports(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function formatRawAmount(raw, decimals) {
  const negative = raw < 0n;
  const digits = (negative ? -raw : raw)
    .toString()
    .padStart(decimals + 1, '0');

  if (decimals === 0) {
    return `${negative ? '-' : ''}${digits}`;
  }

  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, '');

  return `${negative ? '-' : ''}${whole}${
    fraction ? `.${fraction}` : ''
  }`;
}

function readTokenBalances(records, keys, walletAddress, balances, side) {
  if (!Array.isArray(records)) return false;

  const seenIndexes = new Set();

  for (const item of records) {
    const index = item?.accountIndex;
    const mint = item?.mint;
    const owner = item?.owner;
    const amount = item?.uiTokenAmount?.amount;
    const decimals = item?.uiTokenAmount?.decimals;

    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= keys.length ||
      seenIndexes.has(index) ||
      typeof mint !== 'string' ||
      !validateWalletAddress(mint) ||
      typeof owner !== 'string' ||
      !validateWalletAddress(owner) ||
      !validRawAmount(amount) ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 255
    ) {
      return false;
    }

    seenIndexes.add(index);

    const key = `${index}:${mint}`;
    const existing = balances.get(key);

    if (existing && (
      existing.mint !== mint ||
      existing.decimals !== decimals ||
      existing.owner !== owner
    )) {
      return false;
    }

    const entry = existing || {
      accountIndex: index,
      mint,
      owner,
      decimals,
      beforeRaw: 0n,
      afterRaw: 0n,
      presentBefore: false,
      presentAfter: false
    };

    entry[side === 'before' ? 'beforeRaw' : 'afterRaw'] =
      BigInt(amount);

    entry[side === 'before' ? 'presentBefore' : 'presentAfter'] = true;

    balances.set(key, entry);
  }

  return true;
}

export function analyzeWalletTransaction(tx, walletAddress) {
  if (!validateWalletAddress(walletAddress)) {
    throw new Error('Invalid wallet address');
  }

  if (
    !tx ||
    typeof tx !== 'object' ||
    !tx.transaction?.message ||
    !tx.meta
  ) {
    return incomplete('Transaction or metadata is missing');
  }

  if (tx.meta.err === undefined) {
    return incomplete('Transaction execution status is missing');
  }

  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      reason: 'Transaction execution failed',
      verifiedTrade: false
    };
  }

  const signatures = tx.transaction.signatures;

  if (
    !Array.isArray(signatures) ||
    !isValidTransactionSignature(signatures[0])
  ) {
    return incomplete('Missing or invalid transaction signature');
  }

  const keys = tx.transaction.message.accountKeys;

  if (!Array.isArray(keys) || keys.length === 0) {
    return incomplete('Account keys are missing');
  }

  const normalizedKeys = keys.map(accountKeyString);

  if (normalizedKeys.some(key => !validateWalletAddress(key))) {
    return incomplete('Invalid transaction account key');
  }

  const accountIndex = normalizedKeys.indexOf(walletAddress);

  if (accountIndex < 0) {
    return incomplete('Wallet not found in transaction');
  }

  const preBalances = tx.meta.preBalances;
  const postBalances = tx.meta.postBalances;
  const fee = tx.meta.fee;

  if (
    !Array.isArray(preBalances) ||
    !Array.isArray(postBalances) ||
    preBalances.length !== keys.length ||
    postBalances.length !== keys.length ||
    !preBalances.every(validLamports) ||
    !postBalances.every(validLamports) ||
    !validLamports(fee)
  ) {
    return incomplete('SOL balance metadata is missing or inconsistent');
  }

  const pre = tx.meta.preTokenBalances;
  const post = tx.meta.postTokenBalances;

  if (!Array.isArray(pre) || !Array.isArray(post)) {
    return incomplete('Token balance metadata is missing');
  }

  const balances = new Map();

  if (!readTokenBalances(
    pre, normalizedKeys, walletAddress, balances, 'before'
  )) {
    return incomplete('Invalid pre-transaction token balances');
  }

  if (!readTokenBalances(
    post, normalizedKeys, walletAddress, balances, 'after'
  )) {
    return incomplete('Invalid post-transaction token balances');
  }

  const accountMintBefore = new Map();
  const accountMintAfter = new Map();

  for (const item of pre) {
    accountMintBefore.set(item.accountIndex, item.mint);
  }

  for (const item of post) {
    accountMintAfter.set(item.accountIndex, item.mint);
  }

  for (const [index, mint] of accountMintBefore) {
    const afterMint = accountMintAfter.get(index);

    if (afterMint && afterMint !== mint) {
      return incomplete('Token account mint changed across transaction');
    }
  }

  const accountChanges = [];

  for (const item of balances.values()) {
    if (item.owner !== walletAddress) continue;

    const changeRaw = item.afterRaw - item.beforeRaw;

    if (changeRaw === 0n) continue;

    const before = formatRawAmount(item.beforeRaw, item.decimals);
    const after = formatRawAmount(item.afterRaw, item.decimals);
    const change = formatRawAmount(changeRaw, item.decimals);

    accountChanges.push({
      accountIndex: item.accountIndex,
      accountIndexBefore: item.presentBefore ? item.accountIndex : null,
      accountIndexAfter: item.presentAfter ? item.accountIndex : null,
      mint: item.mint,
      decimals: item.decimals,
      beforeRaw: item.beforeRaw.toString(),
      afterRaw: item.afterRaw.toString(),
      changeRaw: changeRaw.toString(),
      before: Number(before),
      after: Number(after),
      change: Number(change),
      presentBefore: item.presentBefore,
      presentAfter: item.presentAfter
    });
  }

  const mintTotals = new Map();

  for (const item of accountChanges) {
    const old = mintTotals.get(item.mint) || {
      mint: item.mint,
      decimals: item.decimals,
      changeRaw: 0n
    };

    if (old.decimals !== item.decimals) {
      return incomplete('Inconsistent token decimals for mint');
    }

    old.changeRaw += BigInt(item.changeRaw);
    mintTotals.set(item.mint, old);
  }

  const changes = [...mintTotals.values()]
    .filter(item => item.changeRaw !== 0n)
    .map(item => ({
      mint: item.mint,
      decimals: item.decimals,
      changeRaw: item.changeRaw.toString(),
      change: Number(formatRawAmount(item.changeRaw, item.decimals))
    }));

  const received = changes.filter(item => BigInt(item.changeRaw) > 0n);
  const spent = changes.filter(item => BigInt(item.changeRaw) < 0n);

  const isFeePayer = accountIndex === 0;
  const networkFeeLamports = isFeePayer ? fee : 0;

  const adjustedSolChangeLamports =
    postBalances[accountIndex] -
    preBalances[accountIndex] +
    networkFeeLamports;

  let status = 'AMBIGUOUS';
  let reason = 'Insufficient evidence to identify a swap';
  let candidateType = null;
  let confidence = 'NONE';

  const threshold = 5000;

  if (received.length && spent.length) {
    status = 'SWAP_CANDIDATE';
    reason = 'Multiple token balance directions detected';
    candidateType = 'TOKEN_TO_TOKEN';
    confidence = 'MEDIUM';
  } else if (
    received.length &&
    adjustedSolChangeLamports < -threshold
  ) {
    status = 'SWAP_CANDIDATE';
    reason = 'SOL decreased while tokens increased';
    candidateType = 'SOL_TO_TOKEN';
    confidence = 'LOW';
  } else if (
    spent.length &&
    adjustedSolChangeLamports > threshold
  ) {
    status = 'SWAP_CANDIDATE';
    reason = 'Tokens decreased while SOL increased';
    candidateType = 'TOKEN_TO_SOL';
    confidence = 'LOW';
  } else if (changes.length) {
    status = 'TOKEN_TRANSFER_OR_SINGLE_ASSET';
    reason = 'Single-direction token movement detected';
  }

  return {
    status,
    reason,
    candidateType,
    confidence,
    requiresDexInstructionValidation: status === 'SWAP_CANDIDATE',
    walletAddress,
    signature: signatures[0],
    slot: tx.slot ?? null,
    blockTime: tx.blockTime ?? null,
    networkFeeLamports,
    adjustedSolChangeLamports,
    tokenChanges: changes,
    accountTokenChanges: accountChanges,
    receivedMints: received.map(x => x.mint),
    spentMints: spent.map(x => x.mint),
    evidence: {
      transactionSucceeded: true,
      walletFound: true,
      feePayer: isFeePayer,
      tokenBalanceChangesAvailable: accountChanges.length > 0
    },
    verifiedTrade: false
  };
}
