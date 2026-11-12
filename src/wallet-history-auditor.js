const KNOWN_CLASSIFICATIONS = new Set([
  'NO_CANDIDATE',
  'CORROBORATED_CANDIDATE_UNVERIFIED',
  'JUPITER_ONLY_REVIEW',
  'ANALYZER_ONLY_REVIEW',
  'ANALYSIS_ERROR'
]);

function addReason(reasons, reason) {
  if (!reasons.includes(reason)) reasons.push(reason);
}

export function auditWalletHistory({
  walletAddress,
  collection,
  analysisRecords
} = {}) {
  const reasons = [];

  if (!walletAddress || typeof walletAddress !== 'string') {
    throw new Error('Valid walletAddress is required');
  }

  if (!collection || collection.walletAddress !== walletAddress) {
    throw new Error('Collection wallet does not match requested wallet');
  }

  if (!Array.isArray(analysisRecords)) {
    throw new Error('analysisRecords must be an array');
  }

  const addressReports = collection.addressReports || [];
  const transactions = collection.transactions || {};
  const records = transactions.records || [];
  const failures = collection.failures || [];

  // 1. Audit address discovery and signature pagination.
  const addressCountExpected =
    Number(collection.tokenAccountsDiscovered) + 1;

  const addressCoverageComplete =
    collection.addressLimitReached === false &&
    collection.addressesSelected === addressCountExpected &&
    addressReports.length === addressCountExpected &&
    addressReports.every(report =>
      report.completePagination === true &&
      report.terminationReason === 'END_OF_AVAILABLE_SIGNATURES'
    );

  if (!addressCoverageComplete) {
    addReason(reasons, 'ADDRESS_OR_SIGNATURE_COVERAGE_INCOMPLETE');
  }

  if (failures.length > 0) {
    addReason(reasons, 'COLLECTION_REPORTED_FAILURES');
  }

  // 2. Reconcile every discovered signature with a retrieved transaction.
  const retrievedSignatures = new Set();

  let invalidTransactionRecords = 0;

  for (const record of records) {
    // Pending or failed retrievals are incomplete, not invalid.
    if (record?.status !== 'RETRIEVED') continue;

    if (
      typeof record.signature !== 'string' ||
      !record.transaction ||
      record.transaction?.transaction?.signatures?.[0] !== record.signature ||
      retrievedSignatures.has(record.signature)
    ) {
      invalidTransactionRecords++;
      continue;
    }

    retrievedSignatures.add(record.signature);
  }

  const requested = Number(transactions.requested);
  const retrieved = Number(transactions.retrieved);
  const discovered = Number(collection.signaturesDiscovered);

  const transactionCoverageComplete =
    Number.isInteger(requested) &&
    Number.isInteger(retrieved) &&
    Number.isInteger(discovered) &&
    requested === discovered &&
    retrieved === requested &&
    records.length === requested &&
    retrievedSignatures.size === requested &&
    Number(transactions.missing) === 0 &&
    Number(transactions.errors) === 0 &&
    Number(transactions.invalid) === 0 &&
    transactions.limitReached === false &&
    invalidTransactionRecords === 0;

  if (!transactionCoverageComplete) {
    addReason(reasons, 'TRANSACTION_RETRIEVAL_INCOMPLETE');
  }

  // 3. Require exactly one matching analysis per retrieved transaction.
  const analysesBySignature = new Map();
  let invalidAnalyses = 0;

  for (const analysis of analysisRecords) {
    if (
      !analysis ||
      analysis.walletAddress !== walletAddress ||
      typeof analysis.signature !== 'string' ||
      !retrievedSignatures.has(analysis.signature) ||
      analysesBySignature.has(analysis.signature)
    ) {
      invalidAnalyses++;
      continue;
    }

    analysesBySignature.set(analysis.signature, analysis);
  }

  const analysisCoverageComplete =
    invalidAnalyses === 0 &&
    analysesBySignature.size === retrievedSignatures.size;

  if (!analysisCoverageComplete) {
    addReason(reasons, 'TRANSACTION_ANALYSIS_COVERAGE_INCOMPLETE');
  }

  // 4. Review classifications. A candidate is not a verified trade.
  let nonTradeTransactions = 0;
  let unresolvedSwapCandidates = 0;
  let independentlyVerifiedTrades = 0;
  let analysisErrors = 0;

  for (const signature of retrievedSignatures) {
    const analysis = analysesBySignature.get(signature);

    if (!analysis) continue;

    if (
      analysis.runStatus !== 'COMPLETED' ||
      !KNOWN_CLASSIFICATIONS.has(analysis.classification)
    ) {
      analysisErrors++;
      continue;
    }

    if (analysis.classification === 'NO_CANDIDATE') {
      nonTradeTransactions++;
      continue;
    }

    const verification = analysis.verification || {};

    const verified =
      analysis.verifiedTrade === true &&
      verification.transactionSucceeded === true &&
      verification.dexInstructionVerified === true &&
      verification.walletBalanceVerified === true;

    if (verified) {
      independentlyVerifiedTrades++;
    } else {
      unresolvedSwapCandidates++;
    }
  }

  if (analysisErrors > 0) {
    addReason(reasons, 'TRANSACTION_ANALYSIS_ERRORS');
  }

  if (unresolvedSwapCandidates > 0) {
    addReason(reasons, 'UNVERIFIED_SWAP_CANDIDATES');
  }

  // 5. Current token-account discovery cannot prove lifetime account coverage.
  // No historical closed-account index exists in the current architecture.
  const historicalAccountCoverageVerified = false;

  addReason(
    reasons,
    'HISTORICAL_TOKEN_ACCOUNT_COVERAGE_NOT_ESTABLISHED'
  );

  // 6. No historical USD-price certification or complete trade audit exists yet.
  const historicalPriceCoverageVerified = false;

  addReason(
    reasons,
    'INDEPENDENT_HISTORICAL_TRADE_AND_PRICE_AUDIT_PENDING'
  );

  const collectionComplete =
    collection.collectionComplete === true &&
    addressCoverageComplete &&
    transactionCoverageComplete &&
    failures.length === 0;

  const analysisComplete =
    analysisCoverageComplete && analysisErrors === 0;

  let status = 'PENDING_HISTORICAL_ACCOUNT_COVERAGE';

  if (!collectionComplete) {
    status = 'INCOMPLETE_COLLECTION';
  } else if (!analysisComplete) {
    status = 'INCOMPLETE_TRANSACTION_ANALYSIS';
  } else if (unresolvedSwapCandidates > 0) {
    status = 'PENDING_TRADE_VERIFICATION';
  }

  // Intentionally fail-closed. This version cannot certify lifetime history.
  return {
    walletAddress,
    coverageScope: 'ALL_PROVIDER_AVAILABLE_HISTORY',
    status,
    historyVerified: false,
    qualifiedForWalletRanking: false,
    canEvaluateWinRate: false,

    coverage: {
      collectionComplete,
      addressCoverageComplete,
      transactionCoverageComplete,
      analysisCoverageComplete,
      historicalAccountCoverageVerified,
      historicalPriceCoverageVerified
    },

    counts: {
      tokenAccountsDiscovered:
        Number(collection.tokenAccountsDiscovered) || 0,
      addressesChecked: addressReports.length,
      signaturesDiscovered: discovered || 0,
      transactionsRetrieved: retrieved || 0,
      transactionsAnalyzed: analysesBySignature.size,
      nonTradeTransactions,
      unresolvedSwapCandidates,
      independentlyVerifiedTrades,
      analysisErrors,
      invalidTransactionRecords
    },

    reasons
  };
}
