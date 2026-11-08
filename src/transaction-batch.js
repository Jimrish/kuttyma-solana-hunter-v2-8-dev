import { getTransaction } from './helius-provider.js';
import { isValidTransactionSignature } from './signature-validator.js';

export const TRANSACTION_LIMITS = Object.freeze({
  maxTransactionsPerWallet: 200
});

export async function retrieveTransactionBatch(
  signatures,
  fetchTransaction,
  { maxTransactions = 200 } = {}
) {
  if (!Array.isArray(signatures)) {
    throw new Error('Signatures must be an array');
  }

  if (typeof fetchTransaction !== 'function') {
    throw new Error('Transaction fetcher is required');
  }

  if (
    !Number.isInteger(maxTransactions) ||
    maxTransactions < 1 ||
    maxTransactions > TRANSACTION_LIMITS.maxTransactionsPerWallet
  ) {
    throw new Error('Invalid transaction safety limit');
  }

  const selected = signatures.slice(0, maxTransactions);
  const records = [];
  const seen = new Set();

  for (const item of selected) {
    const signature =
      typeof item === 'string' ? item : item?.signature;

    if (
      typeof signature !== 'string' ||
      signature.length < 80 ||
      seen.has(signature)
    ) {
      records.push({
        signature: signature ?? null,
        status: 'INVALID_OR_DUPLICATE_SIGNATURE',
        transaction: null,
        error: null
      });
      continue;
    }

    seen.add(signature);

    try {
      const transaction = await fetchTransaction(signature);

      if (!transaction) {
        records.push({
          signature,
          status: 'MISSING_TRANSACTION',
          transaction: null,
          error: null
        });
        continue;
      }

      records.push({
        signature,
        status: 'RETRIEVED',
        transaction,
        error: null,
        verifiedTrade: false
      });
    } catch (error) {
      records.push({
        signature,
        status: 'RPC_ERROR',
        transaction: null,
        error: String(error?.message || 'Unknown RPC error')
      });
    }
  }

  const retrieved = records.filter(x => x.status === 'RETRIEVED').length;
  const missing = records.filter(x => x.status === 'MISSING_TRANSACTION').length;
  const errors = records.filter(x => x.status === 'RPC_ERROR').length;
  const invalid = records.filter(
    x => x.status === 'INVALID_OR_DUPLICATE_SIGNATURE'
  ).length;

  return {
    requested: selected.length,
    retrieved,
    missing,
    errors,
    invalid,
    limitReached: signatures.length > maxTransactions,
    records,
    retrievalComplete:
      signatures.length <= maxTransactions &&
      missing === 0 &&
      errors === 0 &&
      invalid === 0,
    historicalCoverageVerified: false
  };
}

export async function fetchWalletTransactions(signatures, options = {}) {
  return retrieveTransactionBatch(
    signatures,
    getTransaction,
    options
  );
}
