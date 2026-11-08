import { isValidTransactionSignature } from './signature-validator.js';
import bs58 from 'bs58';

export const JUPITER_V6_PROGRAM_ID =
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

const TOKEN_PROGRAM_ID =
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

const WSOL_MINT =
  'So11111111111111111111111111111111111111112';

const JUPITER_SWAP_DISCRIMINATORS = new Map([
  ['e517cb977ae3ad2a', 'route']
]);

function decodeJupiterSwapInstruction(data) {
  if (typeof data !== 'string') return null;

  try {
    const bytes = bs58.decode(data);
    if (bytes.length < 8) return null;

    return JUPITER_SWAP_DISCRIMINATORS.get(
      Buffer.from(bytes.subarray(0, 8)).toString('hex')
    ) || null;
  } catch {
    return null;
  }
}

function accountKeyString(key) {
  if (typeof key === 'string') return key;

  return key?.pubkey?.toBase58?.() ||
    key?.pubkey ||
    key?.toBase58?.() ||
    null;
}

function resolveProgramId(ix, keys) {
  const value = ix.programId ??
    (Number.isInteger(ix.programIdIndex)
      ? keys[ix.programIdIndex]
      : null);

  return accountKeyString(value);
}

function resolveAccount(account, keys) {
  if (Number.isInteger(account)) return keys[account] ?? null;
  return accountKeyString(account);
}

function instructionRecords(tx, keys) {
  const top = tx.transaction.message.instructions || [];
  const innerGroups = tx.meta.innerInstructions || [];

  const topRecords = top.map((ix, index) => ({
    location: 'TOP',
    topIndex: index,
    parentIndex: null,
    innerIndex: null,
    ix,
    programId: resolveProgramId(ix, keys),
    instructionType: decodeJupiterSwapInstruction(ix.data)
  }));

  const innerRecords = [];

  for (const group of innerGroups) {
    for (const [innerIndex, ix] of
      (group.instructions || []).entries()) {
      innerRecords.push({
        location: 'INNER',
        topIndex: group.index,
        parentIndex: group.index,
        innerIndex,
        ix,
        programId: resolveProgramId(ix, keys),
        instructionType: decodeJupiterSwapInstruction(ix.data)
      });
    }
  }

  return { topRecords, innerRecords };
}

function parsedInfo(record, expectedProgram, expectedType) {
  const info = record.ix?.parsed?.info;

  if (
    record.programId !== expectedProgram ||
    record.ix?.parsed?.type !== expectedType ||
    !info
  ) {
    return null;
  }

  return info;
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

  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function tokenBalanceChanges(pre, post, walletAddress, keys) {
  const balances = new Map();

  for (const [records, side] of [
    [pre, 'before'],
    [post, 'after']
  ]) {
    const seenIndexes = new Set();

    for (const item of records) {
      if (
        !Number.isInteger(item?.accountIndex) ||
        item.accountIndex < 0 ||
        item.accountIndex >= keys.length
      ) {
        throw new Error('Invalid token balance account index');
      }

      if (seenIndexes.has(item.accountIndex)) {
        throw new Error('Duplicate token balance account index');
      }
      seenIndexes.add(item.accountIndex);

      if (
        typeof item.mint !== 'string' ||
        !/^\d+$/.test(item.uiTokenAmount?.amount ?? '') ||
        !Number.isInteger(item.uiTokenAmount?.decimals) ||
        item.uiTokenAmount.decimals < 0 ||
        item.uiTokenAmount.decimals > 255
      ) {
        throw new Error('Invalid raw token balance record');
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

  return [...balances.values()].map(item => {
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
  }).filter(item => BigInt(item.changeRaw) !== 0n);
}

function getAccountTokenBalanceDelta({
  pre,
  post,
  keys,
  account,
  expectedMint,
  expectedDecimals,
  expectedOwner
}) {
  const accountIndex = keys.indexOf(account);
  if (accountIndex < 0) return null;

  const find = records =>
    records.filter(item => item.accountIndex === accountIndex);

  const before = find(pre);
  const after = find(post);

  if (before.length !== 1 || after.length !== 1) return null;

  const a = before[0];
  const b = after[0];

  for (const item of [a, b]) {
    if (
      item.mint !== expectedMint ||
      item.uiTokenAmount?.decimals !== expectedDecimals ||
      !/^\d+$/.test(item.uiTokenAmount?.amount ?? '') ||
      item.programId !== TOKEN_PROGRAM_ID
    ) return null;

    if (expectedOwner && item.owner !== expectedOwner) return null;
  }

  if (a.owner !== b.owner) return null;

  const beforeRaw = BigInt(a.uiTokenAmount.amount);
  const afterRaw = BigInt(b.uiTokenAmount.amount);

  return {
    accountIndex,
    owner: a.owner,
    mint: a.mint,
    decimals: expectedDecimals,
    changeRaw: (afterRaw - beforeRaw).toString()
  };
}

function reconstructTemporaryWsol({
  topRecords,
  innerRecords,
  keys,
  walletAddress,
  spent,
  pre,
  post,
  meta
}) {
  const routes = topRecords.filter(record =>
    record.programId === JUPITER_V6_PROGRAM_ID &&
    record.instructionType === 'route'
  );

  for (const route of routes) {
    const routeAccounts = new Set(
      (route.ix.accounts || [])
        .map(account => resolveAccount(account, keys))
        .filter(Boolean)
    );

    const routeInner = innerRecords.filter(
      record => record.parentIndex === route.topIndex
    );

    const creations = innerRecords.filter(record => {
      const info = parsedInfo(record, '11111111111111111111111111111111', 'createAccount');

      return info?.source === walletAddress &&
        info?.owner === TOKEN_PROGRAM_ID;
    });

    for (const creation of creations) {
      const account = creation.ix.parsed.info.newAccount;

      if (!routeAccounts.has(account)) continue;

      const initialization = innerRecords.find(record => {
        const info = parsedInfo(record, TOKEN_PROGRAM_ID, 'initializeAccount3');

        return record.parentIndex === creation.parentIndex &&
          info?.account === account &&
          info?.mint === WSOL_MINT &&
          info?.owner === walletAddress;
      });

      if (!initialization) continue;

      const output = routeInner.find(record => {
        const info = parsedInfo(record, TOKEN_PROGRAM_ID, 'transfer');

        return info?.destination === account &&
          info?.source &&
          routeAccounts.has(info.source) &&
          /^\d+$/.test(info.amount ?? '') &&
          BigInt(info.amount) > 0n;
      });

      if (!output) continue;

      const outputInfo = output.ix.parsed.info;

      const outputSourceDelta = getAccountTokenBalanceDelta({
        pre,
        post,
        keys,
        account: outputInfo.source,
        expectedMint: WSOL_MINT,
        expectedDecimals: 9
      });

      if (
        !outputSourceDelta ||
        BigInt(outputSourceDelta.changeRaw) !== -BigInt(outputInfo.amount)
      ) continue;

      const closeRecord = topRecords.find(record => {
        const info = parsedInfo(record, TOKEN_PROGRAM_ID, 'closeAccount');

        return info?.account === account &&
          info?.destination === walletAddress &&
          info?.owner === walletAddress &&
          record.topIndex > route.topIndex;
      });

      if (!closeRecord) continue;

      // Reconstruct outgoing WSOL transfers from the temporary account.
      const outgoingTransfers = routeInner.filter(record => {
        const info = parsedInfo(record, TOKEN_PROGRAM_ID, 'transfer');

        return info?.source === account &&
          info?.authority === walletAddress &&
          info?.destination &&
          info.destination !== account &&
          /^\d+$/.test(info.amount ?? '') &&
          BigInt(info.amount) > 0n;
      });

      const grossOutputRaw = BigInt(outputInfo.amount);
      const outgoingRaw = outgoingTransfers.reduce(
        (sum, record) => sum + BigInt(record.ix.parsed.info.amount),
        0n
      );
      const netRaw = grossOutputRaw - outgoingRaw;

      const walletIndex = keys.indexOf(walletAddress);
      const preBalances = meta?.preBalances;
      const postBalances = meta?.postBalances;
      const fee = meta?.fee;

      let walletDelta = null;
      let settlementReason = null;
      let reconciled = false;

      if (
        walletIndex < 0 ||
        !Array.isArray(preBalances) ||
        !Array.isArray(postBalances) ||
        preBalances.length !== keys.length ||
        postBalances.length !== keys.length ||
        !Number.isSafeInteger(preBalances[walletIndex]) ||
        !Number.isSafeInteger(postBalances[walletIndex]) ||
        !Number.isSafeInteger(fee) ||
        fee < 0
      ) {
        settlementReason = 'Wallet lamport balance or fee metadata unavailable';
      } else if (netRaw <= 0n) {
        settlementReason = 'Net WSOL proceeds are not positive';
      } else {
        walletDelta =
          BigInt(postBalances[walletIndex]) -
          BigInt(preBalances[walletIndex]);

        reconciled = walletDelta + BigInt(fee) === netRaw;

        if (!reconciled) {
          settlementReason = 'Wallet SOL delta does not reconcile with net WSOL and network fee';
        }
      }

      const wsolSettlement = {
        grossOutputRaw: grossOutputRaw.toString(),
        outgoingTransfersRaw: outgoingRaw.toString(),
        outgoingTransfers: outgoingTransfers.map(record => ({
          amountRaw: record.ix.parsed.info.amount,
          source: record.ix.parsed.info.source,
          destination: record.ix.parsed.info.destination,
          authority: record.ix.parsed.info.authority,
          innerIndex: record.innerIndex
        })),
        netProceedsRaw: netRaw > 0n ? netRaw.toString() : null,
        networkFeeLamports:
          Number.isSafeInteger(fee) && fee >= 0 ? String(fee) : null,
        walletLamportDelta: walletDelta?.toString() ?? null,
        reconciled,
        reason: settlementReason
      };

      const inputs = routeInner.filter(record => {
        const info = parsedInfo(record, TOKEN_PROGRAM_ID, 'transfer');

        return info?.authority === walletAddress &&
          info?.source &&
          info?.destination &&
          routeAccounts.has(info.source) &&
          routeAccounts.has(info.destination) &&
          /^\d+$/.test(info.amount ?? '');
      });

      const matchingInputs = inputs.filter(record => {
        const info = record.ix.parsed.info;

        return spent.some(token => {
          if (
            BigInt(token.changeRaw) >= 0n ||
            !token.accountIndexes.some(index => keys[index] === info.source)
          ) return false;

          const inputDelta = getAccountTokenBalanceDelta({
            pre,
            post,
            keys,
            account: info.source,
            expectedMint: token.mint,
            expectedDecimals: token.decimals,
            expectedOwner: walletAddress
          });

          return inputDelta !== null &&
            BigInt(inputDelta.changeRaw) === -BigInt(info.amount);
        });
      });

      if (matchingInputs.length !== 1) continue;

      const inputInfo = matchingInputs[0].ix.parsed.info;

      const inputToken = spent.find(token =>
        BigInt(token.changeRaw) * -1n === BigInt(inputInfo.amount) &&
        token.accountIndexes.some(index => keys[index] === inputInfo.source)
      );

      if (!inputToken) continue;

      const tempIndex = keys.indexOf(account);

      return {
        spentTokens: [{
          ...inputToken
        }],
        receivedTokens: [{
          mint: WSOL_MINT,
          decimals: 9,
          beforeRaw: '0',
          afterRaw: outputInfo.amount,
          changeRaw: outputInfo.amount,
          accountIndexes: tempIndex >= 0 ? [tempIndex] : []
        }],
        wsolLifecycle: {
          account,
          accountIndex: tempIndex,
          owner: walletAddress,
          mint: WSOL_MINT,
          routeInstructionIndex: route.topIndex,
          creation: {
            parentIndex: creation.parentIndex,
            innerIndex: creation.innerIndex,
            lamports: creation.ix.parsed.info.lamports
          },
          initialization: {
            parentIndex: initialization.parentIndex,
            innerIndex: initialization.innerIndex
          },
          inputTransfer: {
            amountRaw: inputInfo.amount,
            source: inputInfo.source,
            destination: inputInfo.destination,
            authority: inputInfo.authority,
            parentIndex: matchingInputs[0].parentIndex,
            innerIndex: matchingInputs[0].innerIndex,
            mint: inputToken.mint
          },
          outputTransfer: {
            amountRaw: outputInfo.amount,
            source: outputInfo.source,
            destination: outputInfo.destination,
            authority: outputInfo.authority,
            parentIndex: output.parentIndex,
            innerIndex: output.innerIndex
          },
          closeAccount: {
            destination: closeRecord.ix.parsed.info.destination,
            topIndex: closeRecord.topIndex
          },
          wsolSettlement,
          attribution: 'Route-associated parsed instruction evidence; not independently verified'
        }
      };
    }
  }

  return null;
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

  const { topRecords, innerRecords } = instructionRecords(tx, keys);
  const allJupiter = [...topRecords, ...innerRecords].filter(
    record => record.programId === JUPITER_V6_PROGRAM_ID
  );

  if (!allJupiter.length) {
    return {
      status: 'NO_JUPITER_INSTRUCTION',
      reason: 'Jupiter V6 instruction not found',
      candidate: false,
      verifiedTrade: false
    };
  }

  // Preserve support for recognized routes at either instruction level.
  // Temporary WSOL reconstruction separately requires a top-level route
  // so its inner instructions can be tied to a specific parent.
  const routes = [...topRecords, ...innerRecords].filter(record =>
    record.programId === JUPITER_V6_PROGRAM_ID &&
    record.instructionType === 'route'
  );

  if (!routes.length) {
    return {
      status: 'JUPITER_NON_SWAP_OR_UNSUPPORTED_INSTRUCTION',
      reason: 'Jupiter program instruction found, but no supported route was recognized',
      candidate: false,
      verifiedTrade: false
    };
  }

  const pre = tx.meta.preTokenBalances;
  const post = tx.meta.postTokenBalances;

  if (!Array.isArray(pre) || !Array.isArray(post)) {
    return incomplete('Token balance metadata missing');
  }

  let changes;

  try {
    changes = tokenBalanceChanges(pre, post, walletAddress, keys);
  } catch (error) {
    return incomplete(error.message);
  }

  const received = changes.filter(item => BigInt(item.changeRaw) > 0n);
  const spent = changes.filter(item => BigInt(item.changeRaw) < 0n);

  const lifecycle = reconstructTemporaryWsol({
    topRecords,
    innerRecords,
    keys,
    walletAddress,
    spent,
    pre,
    post,
    meta: tx.meta
  });

  if (lifecycle) {
    return {
      status: 'JUPITER_SWAP_CANDIDATE',
      reason: 'Jupiter route-associated wallet input and temporary WSOL output lifecycle reconstructed; trade remains unverified',
      candidate: true,
      verifiedTrade: false,
      signature,
      walletAddress,
      instructionCount: routes.length,
      spentTokens: lifecycle.spentTokens,
      receivedTokens: lifecycle.receivedTokens,
      wsolLifecycle: lifecycle.wsolLifecycle,
      historicalCoverageVerified: false
    };
  }

  if (received.length && spent.length) {
    return {
      status: 'JUPITER_SWAP_CANDIDATE',
      reason: 'Jupiter route and two-sided wallet token balance changes detected; trade remains unverified',
      candidate: true,
      verifiedTrade: false,
      signature,
      walletAddress,
      instructionCount: routes.length,
      spentTokens: spent,
      receivedTokens: received,
      historicalCoverageVerified: false
    };
  }

  return {
    status: 'JUPITER_INSTRUCTION_WITHOUT_TWO_SIDED_TOKEN_MOVEMENT',
    reason: 'Jupiter route found, but independently attributable two-sided wallet movements were not established',
    candidate: false,
    verifiedTrade: false,
    instructionCount: routes.length
  };
}
