import { analyzeWalletTransaction } from './transaction-analyzer.js';
import { inspectJupiterV6Swap } from './jupiter-v6-decoder.js';
import { isValidTransactionSignature } from './signature-validator.js';
import { validateWalletAddress } from './helius-provider.js';

export const ANALYZER_VERSION = 'transaction-analyzer-raw-v2';
export const DECODER_VERSION = 'jupiter-v6-decoder-v2';

export function validateLatestRunPointer(database, analysisId, runId) {
  const row = database.prepare(`
    SELECT id
    FROM transaction_analysis_runs
    WHERE id = ? AND analysis_id = ?
  `).get(runId, analysisId);

  if (!row) {
    throw new Error('Latest analysis run does not belong to its parent');
  }

  return true;
}


function incompleteAnalyzer(reason) {
  return {
    status: 'INCOMPLETE',
    reason,
    verifiedTrade: false
  };
}

function failedJupiter(reason) {
  return {
    status: 'ANALYSIS_ERROR',
    reason,
    candidate: false,
    verifiedTrade: false
  };
}

export function analyzeTransactionEvidence(tx, walletAddress) {
  let analyzer;
  let jupiter;
  const errors = [];

  try {
    analyzer = analyzeWalletTransaction(tx, walletAddress);
  } catch (error) {
    analyzer = incompleteAnalyzer(error.message);
    errors.push(`Analyzer: ${error.message}`);
  }

  try {
    jupiter = inspectJupiterV6Swap(tx, walletAddress);
  } catch (error) {
    jupiter = failedJupiter(error.message);
    errors.push(`Jupiter decoder: ${error.message}`);
  }

  const generalCandidate = analyzer.status === 'SWAP_CANDIDATE';
  const jupiterCandidate = jupiter.candidate === true;

  let classification = 'NO_CANDIDATE';
  let candidateType = null;
  let rejectionReason = null;

  if (errors.length) {
    classification = 'ANALYSIS_ERROR';
    rejectionReason = errors.join('; ');
  } else if (generalCandidate && jupiterCandidate) {
    classification = 'CORROBORATED_CANDIDATE_UNVERIFIED';
    candidateType = analyzer.candidateType;
  } else if (jupiterCandidate) {
    classification = 'JUPITER_ONLY_REVIEW';
    rejectionReason =
      'Jupiter candidate lacks independent general-analyzer confirmation';
  } else if (generalCandidate) {
    classification = 'ANALYZER_ONLY_REVIEW';
    rejectionReason =
      'General analyzer candidate lacks Jupiter confirmation';
  }

  return {
    walletAddress,
    signature: tx?.transaction?.signatures?.[0] ?? null,
    slot: tx?.slot ?? null,
    blockTime: tx?.blockTime ?? null,
    classification,
    candidateType,
    rejectionReason,
    analyzer,
    jupiter,
    runStatus: errors.length ? 'ERROR' : 'COMPLETED',
    errorMessage: errors.length ? errors.join('; ') : null,
    verifiedTrade: false,
    historicalCoverageVerified: false,
    qualified: false
  };
}

function insertEvidence(insert, runId, evidence) {
  insert.run(
    runId,
    evidence.evidenceType,
    evidence.mint ?? null,
    evidence.decimals ?? null,
    evidence.amountRaw ?? null,
    evidence.direction ?? null,
    evidence.accountIndex ?? null,
    evidence.accountIndexBefore ?? null,
    evidence.accountIndexAfter ?? null,
    evidence.programId ?? null,
    evidence.instructionIndex ?? null,
    JSON.stringify(evidence.details ?? {})
  );
}

function buildEvidence(result) {
  const evidence = [];

  evidence.push({
    evidenceType: 'ANALYZER_SUMMARY',
    details: {
      status: result.analyzer.status,
      reason: result.analyzer.reason ?? null,
      candidateType: result.analyzer.candidateType ?? null,
      confidence: result.analyzer.confidence ?? 'NONE',
      verifiedTrade: false,
      tokenChanges: result.analyzer.tokenChanges ?? []
    }
  });

  evidence.push({
    evidenceType: 'JUPITER_SUMMARY',
    details: {
      status: result.jupiter.status,
      reason: result.jupiter.reason ?? null,
      instructionCount: result.jupiter.instructionCount ?? 0,
      candidate: result.jupiter.candidate === true,
      verifiedTrade: false
    }
  });

  for (const token of result.analyzer.tokenChanges ?? []) {
    const raw = BigInt(token.changeRaw);

    evidence.push({
      evidenceType: 'ANALYZER_TOKEN_MOVEMENT',
      mint: token.mint,
      decimals: token.decimals,
      amountRaw: token.changeRaw,
      direction: raw < 0n ? 'SPENT' : 'RECEIVED',
      details: {
        source: 'general_analyzer',
        change: token.change
      }
    });
  }

  for (const token of result.analyzer.accountTokenChanges ?? []) {
    const raw = BigInt(token.changeRaw);

    evidence.push({
      evidenceType: 'ANALYZER_ACCOUNT_TOKEN_MOVEMENT',
      mint: token.mint,
      decimals: token.decimals,
      amountRaw: token.changeRaw,
      direction: raw < 0n ? 'SPENT' : 'RECEIVED',
      accountIndex: token.accountIndex,
      accountIndexBefore: token.accountIndexBefore,
      accountIndexAfter: token.accountIndexAfter,
      details: {
        beforeRaw: token.beforeRaw,
        afterRaw: token.afterRaw,
        presentBefore: token.presentBefore,
        presentAfter: token.presentAfter
      }
    });
  }

  for (const [direction, tokens] of [
    ['SPENT', result.jupiter.spentTokens ?? []],
    ['RECEIVED', result.jupiter.receivedTokens ?? []]
  ]) {
    for (const token of tokens) {
      evidence.push({
        evidenceType: 'JUPITER_TOKEN_MOVEMENT',
        mint: token.mint,
        decimals: token.decimals,
        amountRaw: token.changeRaw,
        direction,
        details: {
          beforeRaw: token.beforeRaw ?? null,
          afterRaw: token.afterRaw ?? null,
          accountIndexes: token.accountIndexes ?? []
        }
      });
    }
  }

  if (result.jupiter.wsolLifecycle) {
    const lifecycle = result.jupiter.wsolLifecycle;

    evidence.push({
      evidenceType: 'JUPITER_WSOL_LIFECYCLE',
      mint: lifecycle.mint,
      decimals: 9,
      amountRaw: lifecycle.outputTransfer?.amountRaw ?? null,
      direction: 'RECEIVED',
      accountIndex: lifecycle.accountIndex ?? null,
      programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      instructionIndex: lifecycle.routeInstructionIndex ?? null,
      details: lifecycle
    });

    if (lifecycle.wsolSettlement) {
      const settlement = lifecycle.wsolSettlement;

      evidence.push({
        evidenceType: 'JUPITER_WSOL_SETTLEMENT',
        mint: lifecycle.mint,
        decimals: 9,
        amountRaw: settlement.reconciled
          ? settlement.netProceedsRaw
          : null,
        direction: settlement.reconciled ? 'RECEIVED' : null,
        accountIndex: lifecycle.accountIndex ?? null,
        programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        instructionIndex: lifecycle.routeInstructionIndex ?? null,
        details: settlement
      });
    }
  }

  return evidence;
}

export function analyzeAndStoreTransaction({
  tx,
  walletAddress,
  database
}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('A valid SQLite database connection is required');
  }

  if (!validateWalletAddress(walletAddress)) {
    throw new Error('Invalid wallet address');
  }

  const signature = tx?.transaction?.signatures?.[0];

  if (!isValidTransactionSignature(signature)) {
    throw new Error('Invalid transaction signature');
  }

  const result = analyzeTransactionEvidence(tx, walletAddress);
  const evidence = buildEvidence(result);

  const insertParent = database.prepare(`
    INSERT INTO transaction_analysis (
      wallet_address,
      signature,
      slot,
      block_time,
      analyzer_status,
      jupiter_status,
      candidate_type,
      confidence,
      verified_trade,
      historical_coverage_verified,
      analysis_version,
      rejection_reason,
      classification,
      analyzer_version,
      decoder_version
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '2', ?, ?, ?, ?)
    ON CONFLICT(wallet_address, signature) DO NOTHING
  `);

  const getParent = database.prepare(`
    SELECT id
    FROM transaction_analysis
    WHERE wallet_address = ? AND signature = ?
  `);

  const getNextRunNumber = database.prepare(`
    SELECT COALESCE(MAX(run_number), 0) + 1 AS next_number
    FROM transaction_analysis_runs
    WHERE analysis_id = ?
  `);

  const insertRun = database.prepare(`
    INSERT INTO transaction_analysis_runs (
      analysis_id,
      run_number,
      run_status,
      classification,
      analyzer_status,
      jupiter_status,
      candidate_type,
      confidence,
      rejection_reason,
      error_message,
      analyzer_version,
      decoder_version,
      verified_trade,
      historical_coverage_verified
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
  `);

  const insertRunEvidence = database.prepare(`
    INSERT INTO transaction_analysis_run_evidence (
      analysis_run_id,
      evidence_type,
      mint,
      decimals,
      amount_raw,
      direction,
      account_index,
      account_index_before,
      account_index_after,
      program_id,
      instruction_index,
      evidence_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateParent = database.prepare(`
    UPDATE transaction_analysis
    SET
      slot = ?,
      block_time = ?,
      analyzer_status = ?,
      jupiter_status = ?,
      candidate_type = ?,
      confidence = ?,
      rejection_reason = ?,
      classification = ?,
      latest_run_id = ?,
      analyzer_version = ?,
      decoder_version = ?,
      analysis_version = '2',
      verified_trade = 0,
      historical_coverage_verified = 0
    WHERE id = ?
  `);

  const save = database.transaction(() => {
    const parentInsert = insertParent.run(
      result.walletAddress,
      result.signature,
      result.slot,
      result.blockTime,
      result.analyzer.status,
      result.jupiter.status,
      result.candidateType,
      result.analyzer.confidence ?? 'NONE',
      result.rejectionReason,
      result.classification,
      ANALYZER_VERSION,
      DECODER_VERSION
    );

    const parent = getParent.get(
      result.walletAddress,
      result.signature
    );

    if (!parent) {
      throw new Error('Unable to create or retrieve analysis parent');
    }

    const runNumber = getNextRunNumber.get(parent.id).next_number;

    const runInsert = insertRun.run(
      parent.id,
      runNumber,
      result.runStatus,
      result.classification,
      result.analyzer.status,
      result.jupiter.status,
      result.candidateType,
      result.analyzer.confidence ?? 'NONE',
      result.rejectionReason,
      result.errorMessage,
      ANALYZER_VERSION,
      DECODER_VERSION
    );

    const runId = Number(runInsert.lastInsertRowid);
    validateLatestRunPointer(database, parent.id, runId);

    for (const item of evidence) {
      insertEvidence(insertRunEvidence, runId, item);
    }

    updateParent.run(
      result.slot,
      result.blockTime,
      result.analyzer.status,
      result.jupiter.status,
      result.candidateType,
      result.analyzer.confidence ?? 'NONE',
      result.rejectionReason,
      result.classification,
      runId,
      ANALYZER_VERSION,
      DECODER_VERSION,
      parent.id
    );

    return {
      analysisId: parent.id,
      runId,
      runNumber,
      newlyInserted: parentInsert.changes === 1
    };
  });

  const saved = save();

  return {
    ...result,
    analysisId: saved.analysisId,
    runId: saved.runId,
    runNumber: saved.runNumber,
    newlyInserted: saved.newlyInserted,
    newRun: true
  };
}
