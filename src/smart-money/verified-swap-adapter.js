import { DEX_REGISTRY } from '../dex-registry.js';
import {
  PUMPSWAP_PROGRAM_ID,
  inspectPumpSwapV1
} from './pumpswap-decoder.js';
import {
  JUPITER_V6_PROGRAM_ID,
  inspectJupiterV6Swap
} from '../jupiter-v6-decoder.js';

function keyString(value) {
  if (typeof value === 'string') return value;
  return value?.pubkey?.toBase58?.() ||
    value?.pubkey ||
    value?.toBase58?.() ||
    null;
}

function transactionKeys(tx) {
  const message = tx?.transaction?.message;
  return message?.accountKeys || message?.staticAccountKeys || [];
}

function programIdOf(ix, keys) {
  if (typeof ix?.programId === 'string') return ix.programId;
  if (ix?.programId?.toBase58) return ix.programId.toBase58();

  const index = ix?.programIdIndex;
  return Number.isInteger(index) ? keys[index] || null : null;
}

function hasProgram(tx, programId, includeInner = false) {
  const message = tx?.transaction?.message;
  const keys = transactionKeys(tx).map(keyString);

  const top = (message?.instructions || []).some(
    ix => programIdOf(ix, keys) === programId
  );

  if (top || !includeInner) return top;

  return (tx.meta?.innerInstructions || []).some(group =>
    (group.instructions || []).some(
      ix => programIdOf(ix, keys) === programId
    )
  );
}

function walletIsSigner(tx, walletAddress) {
  const message = tx?.transaction?.message;
  const accounts = transactionKeys(tx);

  const index = accounts.findIndex(
    account => keyString(account) === walletAddress
  );

  if (index < 0) return false;
  if (accounts[index]?.signer === true) return true;

  const required = message?.header?.numRequiredSignatures;
  return Number.isInteger(required) && index < required;
}

function networkFeeEvidence(tx, walletAddress) {
  const accounts = transactionKeys(tx);
  const feePayerAddress = accounts.length
    ? keyString(accounts[0])
    : null;

  const fee = tx?.meta?.fee;
  let networkFeeLamportsRaw = null;

  if (
    (typeof fee === 'number' &&
      Number.isSafeInteger(fee) && fee >= 0) ||
    (typeof fee === 'string' &&
      /^(0|[1-9]\\d*)$/.test(fee) &&
      fee.length <= 100)
  ) {
    networkFeeLamportsRaw = String(fee);
  }

  return {
    feePayerAddress,
    networkFeeLamportsRaw,
    walletPaidNetworkFee: feePayerAddress
      ? feePayerAddress === walletAddress
      : null,
    networkFeeEvidenceStatus:
      feePayerAddress && networkFeeLamportsRaw !== null
        ? 'AVAILABLE'
        : 'UNAVAILABLE'
  };
}

function parseEvidence(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function extractRawMovements(result) {
  const validDecimals = value =>
    Number.isInteger(value) && value >= 0 && value <= 255;

  if (result.spent && result.received) {
    const valid = item =>
      typeof item.mint === 'string' &&
      /^\d+$/.test(item.amountRaw || '') &&
      validDecimals(item.decimals);

    if (!valid(result.spent) || !valid(result.received)) return null;

    return {
      spent: result.spent,
      received: result.received
    };
  }

  if (
    Array.isArray(result.spentTokens) &&
    Array.isArray(result.receivedTokens) &&
    result.spentTokens.length &&
    result.receivedTokens.length
  ) {
    const valid = (item, sign) =>
      typeof item.mint === 'string' &&
      validDecimals(item.decimals) &&
      typeof item.changeRaw === 'string' &&
      (sign === 'negative'
        ? /^-\d+$/.test(item.changeRaw)
        : /^[1-9]\d*$/.test(item.changeRaw));

    if (
      !result.spentTokens.every(item => valid(item, 'negative')) ||
      !result.receivedTokens.every(item => valid(item, 'positive'))
    ) return null;

    return {
      spent: result.spentTokens,
      received: result.receivedTokens
    };
  }

  return null;
}

/**
 * Decode and record a swap candidate.
 *
 * This function NEVER marks a swap VERIFIED.
 * It does not insert into verified_swaps.
 * Raw token quantities remain strings.
 */
export function recordDecodedSwapCandidate({
  database,
  transaction,
  walletAddress
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid Smart Money database required');
  }

  if (typeof walletAddress !== 'string' || !walletAddress) {
    throw new Error('Wallet address required');
  }

  const tx = transaction;
  const signature = tx?.transaction?.signatures?.[0];

  if (!signature || tx?.meta?.err !== null) {
    return {
      recorded: false,
      status: 'REJECTED',
      reason: 'Missing signature or transaction did not succeed'
    };
  }

  if (!walletIsSigner(tx, walletAddress)) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: 'Wallet signer evidence unavailable'
    };
  }

  const supported = [];

  if (hasProgram(tx, PUMPSWAP_PROGRAM_ID)) {
    supported.push({
      programId: PUMPSWAP_PROGRAM_ID,
      decode: inspectPumpSwapV1
    });
  }

  if (hasProgram(tx, JUPITER_V6_PROGRAM_ID, true)) {
    supported.push({
      programId: JUPITER_V6_PROGRAM_ID,
      decode: inspectJupiterV6Swap
    });
  }

  if (supported.length !== 1) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: supported.length
        ? 'Multiple supported DEX programs; attribution is ambiguous'
        : 'No supported decoder program found'
    };
  }

  const selected = supported[0];
  const result = selected.decode(tx, walletAddress);

  if (
    result?.candidate !== true ||
    result?.verifiedTrade !== false ||
    result?.signature !== signature ||
    result?.walletAddress !== walletAddress
  ) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: result?.reason || result?.status ||
        'Decoder did not establish a supported candidate'
    };
  }

  const movements = extractRawMovements(result);

  if (!movements) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: 'Raw token movement evidence unavailable'
    };
  }

  const registryEntry = DEX_REGISTRY.find(
    entry => entry.programId === selected.programId
  );

  if (!registryEntry) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: 'Program is not in the configured DEX registry'
    };
  }

  const dexRow = database.prepare(`
    SELECT verification_status
    FROM dex_programs
    WHERE program_id = ?
  `).get(selected.programId);

  if (dexRow?.verification_status === 'REJECTED') {
    return {
      recorded: false,
      status: 'REJECTED',
      reason: 'DEX program is rejected by the registry audit'
    };
  }

  if (!dexRow) {
    return {
      recorded: false,
      status: 'PENDING',
      reason: 'DEX registry audit must create this program record first'
    };
  }

  const message = tx.transaction.message;
  const keys = transactionKeys(tx);
  const walletIndex = keys.findIndex(
    account => keyString(account) === walletAddress
  );

  const slot = Number.isSafeInteger(tx.slot) ? tx.slot : null;
  const blockTime = Number.isSafeInteger(tx.blockTime)
    ? tx.blockTime
    : null;

  const feeEvidence = networkFeeEvidence(tx, walletAddress);

  const evidence = {
    adapterVersion: 1,
    ...feeEvidence,
    classification: 'SWAP_CANDIDATE_PENDING',
    decoderStatus: result.status,
    decoderCandidate: true,
    verifiedTrade: false,
    programId: selected.programId,
    signature,
    walletAddress,
    walletSigner: true,
    walletAccountIndex: walletIndex,
    instructionIndex: Number.isSafeInteger(result.instructionIndex)
      ? result.instructionIndex
      : null,
    pool: result.pool || null,
    walletSide: result.walletSide || null,
    assetMint: result.assetMint || null,
    baseMint: result.baseMint || null,
    quoteMint: result.quoteMint || null,
    instruction: result.instruction || null,
    minimumOutputMet: result.minimumOutputMet === true,
    rawMovements: movements,
    decoderEvidence: result.evidence || null,
    poolQuoteDistributions: Array.isArray(result.poolQuoteDistributions)
      ? result.poolQuoteDistributions
      : [],
    quoteFeeDistributions: Array.isArray(result.quoteFeeDistributions)
      ? result.quoteFeeDistributions
      : [],
    historicalCoverageVerified: false,
    priceCoverageVerified: false,
    closedTradeVerified: false,
    automaticQualification: false
  };

  const save = database.transaction(() => {
    database.prepare(`
      INSERT INTO wallet_candidates (address, status)
      VALUES (?, 'DISCOVERED')
      ON CONFLICT(address) DO NOTHING
    `).run(walletAddress);

    const existing = database.prepare(`
      SELECT verification_status, evidence_json
      FROM wallet_transactions
      WHERE signature = ? AND wallet_address = ?
    `).get(signature, walletAddress);

    if (
      existing &&
      existing.verification_status !== 'PENDING'
    ) {
      return {
        recorded: false,
        status: existing.verification_status,
        reason: 'Existing transaction has a non-pending verification status'
      };
    }

    const previous = parseEvidence(existing?.evidence_json);

    database.prepare(`
      INSERT INTO wallet_transactions (
        signature, wallet_address, slot, block_time,
        transaction_status, classification,
        verification_status, evidence_json, analyzed_at
      )
      VALUES (?, ?, ?, ?, 'RETRIEVED', ?, 'PENDING', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(signature, wallet_address) DO UPDATE SET
        slot = COALESCE(excluded.slot, wallet_transactions.slot),
        block_time = COALESCE(excluded.block_time, wallet_transactions.block_time),
        transaction_status = 'RETRIEVED',
        classification = excluded.classification,
        evidence_json = excluded.evidence_json,
        analyzed_at = CURRENT_TIMESTAMP
      WHERE wallet_transactions.verification_status = 'PENDING'
    `).run(
      signature,
      walletAddress,
      slot,
      blockTime,
      'SWAP_CANDIDATE_PENDING',
      JSON.stringify({
        ...previous,
        swapCandidate: evidence
      })
    );

    return {
      recorded: true,
      status: 'PENDING',
      signature,
      walletAddress,
      programId: selected.programId,
      decoderStatus: result.status
    };
  });

  return save();
}
