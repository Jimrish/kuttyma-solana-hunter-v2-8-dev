/**
 * DEX instruction evidence verifier.
 *
 * This module identifies instructions belonging to explicitly
 * allowlisted programs. It does NOT independently prove a swap.
 */

function getAccountKeys(tx) {
  const keys = tx?.transaction?.message?.accountKeys || [];

  return keys.map(key => {
    if (typeof key === 'string') return key;

    return key?.pubkey?.toBase58?.()
      || key?.pubkey
      || null;
  });
}

function getInstructionProgramId(ix, accountKeys) {
  if (typeof ix?.programId === 'string') {
    return ix.programId;
  }

  if (ix?.programId?.toBase58) {
    return ix.programId.toBase58();
  }

  if (Number.isInteger(ix?.programIdIndex)) {
    return accountKeys[ix.programIdIndex] || null;
  }

  return null;
}

function collectInstructions(tx) {
  const messageInstructions =
    tx?.transaction?.message?.instructions || [];

  const innerGroups = tx?.meta?.innerInstructions || [];

  const innerInstructions = innerGroups.flatMap(
    group => group.instructions || []
  );

  return [
    ...messageInstructions.map(ix => ({
      instruction: ix,
      level: 'TOP_LEVEL'
    })),
    ...innerInstructions.map(ix => ({
      instruction: ix,
      level: 'INNER'
    }))
  ];
}

export function inspectDexInstructions(tx, allowlistedProgramIds = []) {
  if (!tx?.meta || !tx?.transaction?.message) {
    return {
      status: 'INCOMPLETE',
      matchedPrograms: [],
      verifiedTrade: false,
      reason: 'Incomplete transaction data'
    };
  }

  if (tx.meta.err !== null) {
    return {
      status: 'FAILED',
      matchedPrograms: [],
      verifiedTrade: false,
      reason: 'Transaction execution failed'
    };
  }

  const allowlist = new Set(
    allowlistedProgramIds.filter(
      id => typeof id === 'string' && id.length > 20
    )
  );

  if (allowlist.size === 0) {
    return {
      status: 'NO_ALLOWLIST',
      matchedPrograms: [],
      verifiedTrade: false,
      reason: 'No trusted DEX program IDs configured'
    };
  }

  const accountKeys = getAccountKeys(tx);
  const instructions = collectInstructions(tx);
  const matches = new Map();

  for (const item of instructions) {
    const programId = getInstructionProgramId(
      item.instruction,
      accountKeys
    );

    if (!programId || !allowlist.has(programId)) continue;

    const existing = matches.get(programId) || {
      programId,
      levels: []
    };

    existing.levels.push(item.level);
    matches.set(programId, existing);
  }

  const matchedPrograms = [...matches.values()];

  if (!matchedPrograms.length) {
    return {
      status: 'UNSUPPORTED_PROGRAM',
      matchedPrograms: [],
      verifiedTrade: false,
      reason: 'No allowlisted DEX instruction found'
    };
  }

  return {
    status: 'DEX_INSTRUCTION_FOUND',
    matchedPrograms,
    verifiedTrade: false,
    reason: 'DEX instruction found; swap semantics and asset movements still require validation'
  };
}
