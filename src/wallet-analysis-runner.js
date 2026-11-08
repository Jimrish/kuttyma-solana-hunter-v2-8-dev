import { collectWalletHistory, COLLECTOR_LIMITS } from './wallet-history-collector.js';
import { analyzeAndStoreTransaction } from './transaction-analysis-service.js';

export const WALLET_ANALYSIS_LIMITS = Object.freeze({
  maxTransactions: 50
});

export async function runWalletAnalysis({
  walletAddress,
  database,
  collector = collectWalletHistory,
  analyzer = analyzeAndStoreTransaction,
  collectorDependencies = {},
  limits = {}
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('A valid SQLite database connection is required');
  }

  if (typeof collector !== 'function' || typeof analyzer !== 'function') {
    throw new Error('Collector and analyzer must be functions');
  }

  const requestedLimit = limits.maxTransactions ??
    WALLET_ANALYSIS_LIMITS.maxTransactions;

  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    throw new Error('Invalid transaction limit');
  }

  const runLimits = {
    ...COLLECTOR_LIMITS,
    maxTransactions: Math.min(
      requestedLimit,
      WALLET_ANALYSIS_LIMITS.maxTransactions
    )
  };

  const collection = await collector(
    walletAddress,
    collectorDependencies,
    runLimits
  );

  if (!collection || !Array.isArray(collection.transactions?.records)) {
    throw new Error('Collector returned an invalid transaction report');
  }

  if (collection.walletAddress !== walletAddress) {
    throw new Error("Collector returned a report for a different wallet");
  }

  const existingAnalysis = database.prepare(`
    SELECT id
    FROM transaction_analysis
    WHERE wallet_address = ? AND signature = ?
  `);

  const seen = new Set();

  const report = {
    walletAddress,
    transactionLimit: runLimits.maxTransactions,
    signaturesDiscovered: collection.signaturesDiscovered ?? 0,
    retrieved: 0,
    analyzed: 0,
    skippedExisting: 0,
    duplicateInBatch: 0,
    failed: 0,
    collectionComplete: collection.collectionComplete === true,
    historicalCoverageVerified: false,
    qualifiedForWalletRanking: false,
    tradingExecuted: false,
    errors: []
  };

  for (const record of collection.transactions.records.slice(0, runLimits.maxTransactions)) {
    if (record?.status !== 'RETRIEVED') {
      continue;
    }

    report.retrieved++;

    const signature = record.signature;
    const txSignature = record.transaction?.transaction?.signatures?.[0];

    if (
      typeof signature !== 'string' ||
      txSignature !== signature
    ) {
      report.failed++;
      report.errors.push({
        signature: signature ?? null,
        error: 'Transaction signature mismatch or missing signature'
      });
      continue;
    }

    if (seen.has(signature)) {
      report.duplicateInBatch++;
      continue;
    }

    seen.add(signature);

    try {
      const existing = existingAnalysis.get(walletAddress, signature);

      if (existing) {
        report.skippedExisting++;
        continue;
      }

      analyzer({
        tx: record.transaction,
        walletAddress,
        database
      });

      report.analyzed++;
    } catch (error) {
      report.failed++;
      report.errors.push({
        signature,
        error: String(error?.message || error)
      });
    }
  }

  return report;
}
