import { validateWalletAddress } from '../helius-provider.js';
import { isValidTransactionSignature } from '../signature-validator.js';

const MIN_SOL_MOVEMENT_LAMPORTS = 100_000n;

function keyString(key) {
  if (typeof key === 'string') return key;
  return key?.pubkey?.toBase58?.() || key?.pubkey || null;
}

function collectInstructions(tx, keys) {
  const top = tx?.transaction?.message?.instructions || [];
  const inner = (tx?.meta?.innerInstructions || [])
    .flatMap(group => group.instructions || []);

  return [...top, ...inner].map(ix => {
    if (typeof ix?.programId === 'string') return ix.programId;
    if (ix?.programId?.toBase58) return ix.programId.toBase58();
    if (Number.isInteger(ix?.programIdIndex)) {
      return keys[ix.programIdIndex] || null;
    }
    return null;
  }).filter(Boolean);
}

function changedTokenOwners(tx, keys) {
  const before = tx.meta.preTokenBalances;
  const after = tx.meta.postTokenBalances;

  if (!Array.isArray(before) || !Array.isArray(after)) return [];

  const balances = new Map();

  function add(records, side) {
    for (const item of records) {
      const index = item?.accountIndex;
      const mint = item?.mint;
      const owner = item?.owner;
      const amount = item?.uiTokenAmount?.amount;

      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= keys.length ||
        !validateWalletAddress(mint) ||
        !validateWalletAddress(owner) ||
        typeof amount !== 'string' ||
        !/^[0-9]+$/.test(amount)
      ) {
        return false;
      }

      const id = `${index}:${mint}:${owner}`;
      const row = balances.get(id) || {
        index, mint, owner, before: 0n, after: 0n
      };

      row[side] = BigInt(amount);
      balances.set(id, row);
    }

    return true;
  }

  if (!add(before, 'before') || !add(after, 'after')) return [];

  return [...balances.values()]
    .filter(row => row.before !== row.after)
    .map(row => ({
      owner: row.owner,
      mint: row.mint,
      accountIndex: row.index,
      changeRaw: (row.after - row.before).toString()
    }));
}

function aggregateByMint(movements, owner) {
  const totals = new Map();

  for (const movement of movements) {
    if (movement.owner !== owner) continue;

    const change = BigInt(movement.changeRaw);
    totals.set(
      movement.mint,
      (totals.get(movement.mint) || 0n) + change
    );
  }

  return [...totals.entries()]
    .filter(([, change]) => change !== 0n);
}

function hasOppositeTokenMovements(mintTotals) {
  const changes = mintTotals.map(([, change]) => change);
  return changes.some(change => change > 0n) &&
    changes.some(change => change < 0n);
}

function adjustedSignerSolChange(tx, signerIndex) {
  const before = tx.meta.preBalances;
  const after = tx.meta.postBalances;
  const fee = tx.meta.fee;

  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    signerIndex >= before.length ||
    signerIndex >= after.length ||
    !Number.isSafeInteger(before[signerIndex]) ||
    !Number.isSafeInteger(after[signerIndex]) ||
    !Number.isSafeInteger(fee) ||
    fee < 0
  ) {
    return null;
  }

  let change = BigInt(after[signerIndex]) - BigInt(before[signerIndex]);

  // The fee payer's network fee is not a swap expenditure.
  if (signerIndex === 0) {
    change += BigInt(fee);
  }

  return change;
}

function hasOppositeSolMovement(tx, signerIndex, mintTotals) {
  const solChange = adjustedSignerSolChange(tx, signerIndex);

  if (solChange === null) return false;

  return mintTotals.some(([, tokenChange]) => {
    if (tokenChange > 0n) {
      return solChange <= -MIN_SOL_MOVEMENT_LAMPORTS;
    }

    if (tokenChange < 0n) {
      return solChange >= MIN_SOL_MOVEMENT_LAMPORTS;
    }

    return false;
  });
}

export function extractDexTraderCandidates(
  tx,
  candidateProgramIds = []
) {
  const incomplete = reason => ({
    status: 'INCOMPLETE',
    reason,
    candidates: []
  });

  if (!tx?.transaction?.message || !tx?.meta) {
    return incomplete('Transaction or metadata missing');
  }

  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      reason: 'Transaction execution failed',
      candidates: []
    };
  }

  const signature = tx.transaction.signatures?.[0];

  if (!isValidTransactionSignature(signature)) {
    return incomplete('Invalid transaction signature');
  }

  const rawKeys = tx.transaction.message.accountKeys;

  if (!Array.isArray(rawKeys) || !rawKeys.length) {
    return incomplete('Transaction account keys missing');
  }

  const keys = rawKeys.map(keyString);

  if (keys.some(key => !validateWalletAddress(key))) {
    return incomplete('Invalid transaction account key');
  }

  const programSet = new Set(
    candidateProgramIds.filter(validateWalletAddress)
  );

  if (!programSet.size) {
    return {
      status: 'NO_CANDIDATE_PROGRAMS',
      candidates: []
    };
  }

  const matchedPrograms = [
    ...new Set(
      collectInstructions(tx, keys)
        .filter(programId => programSet.has(programId))
    )
  ];

  if (!matchedPrograms.length) {
    return {
      status: 'NO_CANDIDATE_PROGRAM_MATCH',
      candidates: []
    };
  }

  const signers = rawKeys
    .map((key, index) => ({
      address: keyString(key),
      index,
      isSigner: key && typeof key === 'object' && key.signer === true
    }))
    .filter(item => item.isSigner && item.address);

  const movements = changedTokenOwners(tx, keys);

  const candidates = signers.flatMap(signer => {
    const walletMovements = movements.filter(
      movement => movement.owner === signer.address
    );

    if (!walletMovements.length) return [];

    const mintTotals = aggregateByMint(
      walletMovements,
      signer.address
    );

    const tokenPairEvidence = hasOppositeTokenMovements(mintTotals);
    const solPairEvidence = hasOppositeSolMovement(
      tx,
      signer.index,
      mintTotals
    );

    if (!tokenPairEvidence && !solPairEvidence) return [];

    return [{
      walletAddress: signer.address,
      signature,
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ?? null,
      matchedPrograms,
      tokenMovements: walletMovements,
      evidenceType: tokenPairEvidence
        ? 'OPPOSITE_TOKEN_MINT_MOVEMENTS'
        : 'TOKEN_AND_SOL_MOVEMENTS',
      discoveryStatus: 'PROVISIONAL',
      verificationStatus: 'PENDING',
      reason: 'Signer has paired asset movements; trade closure, profitability, and protocol identity remain unverified'
    }];
  });

  return {
    status: candidates.length ? 'CANDIDATES_FOUND' : 'NO_TRADER_CANDIDATE',
    matchedPrograms,
    candidates
  };
}
