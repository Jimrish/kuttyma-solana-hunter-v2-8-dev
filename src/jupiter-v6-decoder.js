import { isValidTransactionSignature } from './signature-validator.js';
import bs58 from 'bs58';

export const JUPITER_V6_PROGRAM_ID =
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

const JUPITER_SWAP_DISCRIMINATORS = new Map([
  ['e517cb977ae3ad2a', 'route']
]);

function decodeJupiterSwapInstruction(data) {
  if (typeof data !== 'string') return null;

  try {
    const bytes = bs58.decode(data);
    if (bytes.length < 8) return null;

    const discriminator = Buffer
      .from(bytes.subarray(0, 8))
      .toString('hex');

    return JUPITER_SWAP_DISCRIMINATORS.get(discriminator) || null;
  } catch {
    return null;
  }
}

function accountKeyString(key) {
  if (typeof key === 'string') return key;
  return key?.pubkey?.toBase58?.() || key?.pubkey || null;
}

function collectInstructions(tx, keys) {
  const top = tx.transaction.message.instructions || [];
  const innerGroups = tx.meta.innerInstructions || [];

  return [
    ...top,
    ...innerGroups.flatMap(group => group.instructions || [])
  ].map(ix => {
    let programId = ix.programId || null;

    if (!programId && Number.isInteger(ix.programIdIndex)) {
      programId = keys[ix.programIdIndex] || null;
    }

    return {
      programId:
        typeof programId === 'string'
          ? programId
          : accountKeyString(programId),
      data: ix.data || null,
      instructionType: decodeJupiterSwapInstruction(ix.data)
    };
  });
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

export function inspectJupiterV6Swap(tx, walletAddress) {
  const incomplete = reason => ({
    status: 'INCOMPLETE',
    reason,
    candidate: false,
    verifiedTrade: false
  });

  if (typeof walletAddress !== 'string' || !walletAddress) {
    return incomplete('Wallet address missing');
  }

  if (!tx?.transaction?.message || !tx?.meta) {
    return incomplete('Transaction metadata missing');
  }

  if (tx.meta.err !== null) {
    return tx.meta.err === undefined
      ? incomplete('Execution status missing')
      : {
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

  const keys = (tx.transaction.message.accountKeys || [])
    .map(accountKeyString);

  if (keys.some(key => typeof key !== 'string')) {
    return incomplete('Invalid transaction account key');
  }

  if (!keys.includes(walletAddress)) {
    return incomplete('Wallet not present in transaction');
  }

  const instructions = collectInstructions(tx, keys);

  const allJupiterInstructions = instructions.filter(
    ix => ix.programId === JUPITER_V6_PROGRAM_ID
  );

  if (!allJupiterInstructions.length) {
    return {
      status: 'NO_JUPITER_INSTRUCTION',
      reason: 'Jupiter V6 instruction not found',
      candidate: false,
      verifiedTrade: false
    };
  }

  const jupiterInstructions = allJupiterInstructions.filter(
    ix => ix.instructionType !== null
  );

  if (!jupiterInstructions.length) {
    return {
      status: 'JUPITER_NON_SWAP_OR_UNSUPPORTED_INSTRUCTION',
      reason: 'Jupiter program instruction found, but its swap discriminator is not recognized',
      candidate: false,
      verifiedTrade: false
    };
  }

  const pre = tx.meta.preTokenBalances;
  const post = tx.meta.postTokenBalances;

  if (!Array.isArray(pre) || !Array.isArray(post)) {
    return incomplete('Token balance metadata missing');
  }

  const balances = new Map();

  for (const [records, side] of [[pre, 'before'], [post, 'after']]) {
    const seenIndexes = new Set();

    for (const item of records) {
      if (
        !Number.isInteger(item?.accountIndex) ||
        item.accountIndex < 0 ||
        item.accountIndex >= keys.length
      ) {
        return incomplete('Invalid token balance account index');
      }

      if (seenIndexes.has(item.accountIndex)) {
        return incomplete('Duplicate token balance account index');
      }
      seenIndexes.add(item.accountIndex);

      if (
        typeof item.mint !== 'string' ||
        !/^\d+$/.test(item.uiTokenAmount?.amount ?? '') ||
        !Number.isInteger(item.uiTokenAmount?.decimals) ||
        item.uiTokenAmount.decimals < 0 ||
        item.uiTokenAmount.decimals > 255
      ) {
        return incomplete('Invalid raw token balance record');
      }

      if (item.owner !== walletAddress) continue;

      const raw = BigInt(item.uiTokenAmount.amount);
      const key = `${item.mint}:${item.uiTokenAmount.decimals}`;

      const entry = balances.get(key) || {
        mint: item.mint,
        decimals: item.uiTokenAmount.decimals,
        beforeRaw: 0n,
        afterRaw: 0n,
        accountIndexes: new Set()
      };

      entry[side === 'before' ? 'beforeRaw' : 'afterRaw'] += raw;
      entry.accountIndexes.add(item.accountIndex);
      balances.set(key, entry);
    }
  }

  const changes = [...balances.values()]
    .map(item => {
      const changeRaw = item.afterRaw - item.beforeRaw;

      return {
        mint: item.mint,
        decimals: item.decimals,
        beforeRaw: item.beforeRaw.toString(),
        afterRaw: item.afterRaw.toString(),
        changeRaw: changeRaw.toString(),
        before: Number(formatRawAmount(item.beforeRaw, item.decimals)),
        after: Number(formatRawAmount(item.afterRaw, item.decimals)),
        change: Number(formatRawAmount(changeRaw, item.decimals)),
        accountIndexes: [...item.accountIndexes]
      };
    })
    .filter(item => BigInt(item.changeRaw) !== 0n);

  const received = changes.filter(item => BigInt(item.changeRaw) > 0n);
  const spent = changes.filter(item => BigInt(item.changeRaw) < 0n);

  if (!received.length || !spent.length) {
    return {
      status: 'JUPITER_INSTRUCTION_WITHOUT_TWO_SIDED_TOKEN_MOVEMENT',
      reason: 'Jupiter instruction found, but matching wallet token movements were not established',
      candidate: false,
      verifiedTrade: false,
      instructionCount: jupiterInstructions.length
    };
  }

  return {
    status: 'JUPITER_SWAP_CANDIDATE',
    reason: 'Jupiter instruction and two-sided wallet token movements detected; protocol semantics and routed balance attribution remain unaudited',
    candidate: true,
    verifiedTrade: false,
    signature,
    walletAddress,
    instructionCount: jupiterInstructions.length,
    spentTokens: spent,
    receivedTokens: received,
    historicalCoverageVerified: false
  };
}
