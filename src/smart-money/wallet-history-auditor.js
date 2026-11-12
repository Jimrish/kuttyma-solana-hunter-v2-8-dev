import {
  getWalletSignatures,
  getTransaction,
  validateWalletAddress
} from '../helius-provider.js';

import { isValidTransactionSignature } from '../signature-validator.js';
import { recordDecodedSwapCandidate } from './verified-swap-adapter.js';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withRetry(fn, attempts = 3) {
  let lastError;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        await sleep(500 * (attempt + 1));
      }
    }
  }

  throw lastError;
}

function latestEligibleCandidates(database, limit) {
  const rows = database.prepare(`
    SELECT c.address, s.discovery_run_id, s.metadata_json
    FROM wallet_candidates c
    JOIN wallet_candidate_sources s
      ON s.wallet_address = c.address
    WHERE s.id = (
      SELECT MAX(s2.id)
      FROM wallet_candidate_sources s2
      WHERE s2.wallet_address = c.address
    )
    ORDER BY c.last_seen_at DESC
    LIMIT ?
  `).all(limit);

  return rows.filter(row => {
    try {
      const metadata = JSON.parse(row.metadata_json || '{}');
      return metadata.requiresStrictRediscovery !== true;
    } catch {
      return false;
    }
  });
}

export async function auditWalletHistory({
  database,
  walletAddress,
  discoveryRunId = null,
  pageSize = 100,
  maxPages = 2,
  maxTransactions = 200,
  fetchSignatures = getWalletSignatures,
  fetchTransaction = getTransaction,
  decodeSwapCandidates = false
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid Smart Money database required');
  }

  if (!validateWalletAddress(walletAddress)) {
    throw new Error('Invalid wallet address');
  }

  if (
    !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
    !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 20 ||
    !Number.isInteger(maxTransactions) ||
    maxTransactions < 1 || maxTransactions > 2000
  ) {
    throw new Error('Invalid wallet audit limits');
  }

  const audit = database.prepare(`
    INSERT INTO wallet_audits (
      wallet_address, discovery_run_id, coverage_scope,
      status, coverage_complete, price_coverage_complete
    )
    VALUES (?, ?, 'WALLET_ADDRESS_SIGNATURE_HISTORY', 'IN_PROGRESS', 0, 0)
  `).run(walletAddress, discoveryRunId);

  const auditId = Number(audit.lastInsertRowid);
  if (typeof decodeSwapCandidates !== 'boolean') {
    throw new Error('decodeSwapCandidates must be boolean');
  }

  const signatures = new Map();

  let pagesFetched = 0;
  let paginationExhausted = false;
  let signatureErrors = 0;
  let transactionsRetrieved = 0;
  let transactionErrors = 0;
  let failedTransactions = 0;
  let cursor = null;

  try {
    for (let page = 0; page < maxPages; page++) {
      if (signatures.size >= maxTransactions) break;

      const remaining = maxTransactions - signatures.size;
      const limit = Math.min(pageSize, remaining);

      const rows = await withRetry(() =>
        fetchSignatures(walletAddress, {
          limit,
          ...(cursor ? { before: cursor } : {})
        })
      );

      pagesFetched++;

      if (!Array.isArray(rows)) {
        throw new Error('Signature provider returned an invalid response');
      }

      if (rows.length === 0) {
        paginationExhausted = true;
        break;
      }

      for (const row of rows) {
        if (!isValidTransactionSignature(row.signature)) {
          signatureErrors++;
          continue;
        }

        if (!signatures.has(row.signature)) {
          signatures.set(row.signature, row);
        }
      }

      const lastSignature = rows.at(-1)?.signature;

      if (!lastSignature || !isValidTransactionSignature(lastSignature)) {
        signatureErrors++;
        break;
      }

      cursor = lastSignature;

      if (rows.length < limit) {
        paginationExhausted = true;
        break;
      }
    }

    const saveTransaction = database.prepare(`
      INSERT INTO wallet_transactions (
        signature, wallet_address, slot, block_time,
        transaction_status, verification_status, evidence_json
      )
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?)
      ON CONFLICT(signature, wallet_address) DO UPDATE SET
        slot = COALESCE(excluded.slot, wallet_transactions.slot),
        block_time = COALESCE(excluded.block_time, wallet_transactions.block_time),
        transaction_status = CASE
          WHEN wallet_transactions.transaction_status = 'RETRIEVED'
            THEN 'RETRIEVED'
          ELSE excluded.transaction_status
        END,
        evidence_json = excluded.evidence_json
    `);

    const persist = database.transaction(items => {
      for (const item of items) {
        saveTransaction.run(...item);
      }
    });

    const records = [];
    const decoderQueue = [];

    for (const [signature, row] of signatures) {
      if (row.status === 'FAILED') {
        failedTransactions++;

        records.push([
          signature, walletAddress, row.slot ?? null,
          row.blockTime ?? null, 'FAILED',
          JSON.stringify({ signatureStatus: 'FAILED' })
        ]);
        continue;
      }

      try {
        const tx = await withRetry(() => fetchTransaction(signature));

        if (!tx) {
          transactionErrors++;

          records.push([
            signature, walletAddress, row.slot ?? null,
            row.blockTime ?? null, 'ERROR',
            JSON.stringify({ retrievalError: 'TRANSACTION_NOT_RETURNED' })
          ]);
          continue;
        }

        transactionsRetrieved++;

        if (decodeSwapCandidates && tx.meta?.err === null &&
            tx.transaction?.signatures?.[0] === signature &&
            tx.transaction?.message) {
          decoderQueue.push({ signature, transaction: tx });
        }

        records.push([
          signature, walletAddress, row.slot ?? null,
          row.blockTime ?? null, 'RETRIEVED',
          JSON.stringify({
            retrieved: true,
            transactionSucceeded: tx.meta?.err == null,
            transactionAnalyzed: false,
            tradeVerified: false
          })
        ]);
      } catch (error) {
        transactionErrors++;

        records.push([
          signature, walletAddress, row.slot ?? null,
          row.blockTime ?? null, 'ERROR',
          JSON.stringify({
            retrievalError: String(error?.message || error)
          })
        ]);
      }
    }

    persist(records);

    let swapCandidatesRecorded = 0;
    let swapCandidatesSkipped = 0;
    let swapDecoderErrors = 0;
    const swapSkipReasons = {};

    for (const item of decoderQueue) {
      try {
        const result = recordDecodedSwapCandidate({
          database,
          transaction: item.transaction,
          walletAddress
        });

        if (result.recorded === true) {
          swapCandidatesRecorded++;
        } else {
          swapCandidatesSkipped++;
          const reason = result.reason || 'UNSPECIFIED';
          swapSkipReasons[reason] = (swapSkipReasons[reason] || 0) + 1;
        }
      } catch (error) {
        swapDecoderErrors++;
        const reason = String(error?.message || error);
        swapSkipReasons[`ERROR: ${reason}`] =
          (swapSkipReasons[`ERROR: ${reason}`] || 0) + 1;
      }
    }

    const times = [...signatures.values()]
      .map(row => row.blockTime)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);

    const coverage = {
      walletAddress,
      pagesFetched,
      pageSize,
      maxPages,
      maxTransactions,
      signaturesDiscovered: signatures.size,
      transactionsRetrieved,
      swapCandidatesRecorded,
      swapCandidatesSkipped,
      swapDecoderErrors,
      swapSkipReasons,
      failedTransactions,
      transactionErrors,
      signatureErrors,
      paginationExhausted,
      historyCoverageComplete: false,
      tokenAccountHistoryComplete: false,
      priceCoverageComplete: false,
      closedTradesVerified: false,
      automaticQualification: false,
      reason: 'Bounded wallet-address scan; lifetime and token-account history not independently established'
    };

    database.prepare(`
      UPDATE wallet_audits
      SET status = 'INCOMPLETE',
          history_start = ?,
          history_end = ?,
          signatures_discovered = ?,
          transactions_retrieved = ?,
          transactions_analyzed = 0,
          coverage_complete = 0,
          price_coverage_complete = 0,
          report_json = ?
      WHERE id = ?
    `).run(
      times.length ? new Date(times[0] * 1000).toISOString() : null,
      times.length ? new Date(times.at(-1) * 1000).toISOString() : null,
      signatures.size,
      transactionsRetrieved,
      JSON.stringify(coverage),
      auditId
    );

    return { auditId, status: 'INCOMPLETE', ...coverage };
  } catch (error) {
    database.prepare(`
      UPDATE wallet_audits
      SET status = 'INCOMPLETE',
          report_json = ?,
          transactions_analyzed = 0,
          coverage_complete = 0,
          price_coverage_complete = 0
      WHERE id = ?
    `).run(JSON.stringify({
      error: String(error?.message || error),
      historyCoverageComplete: false
    }), auditId);

    throw error;
  }
}

export async function auditDiscoveredWallets({
  database,
  maxWallets = 3,
  pageSize = 100,
  maxPages = 2,
  maxTransactions = 200,
  decodeSwapCandidates = false
} = {}) {
  if (typeof decodeSwapCandidates !== 'boolean') {
    throw new Error('decodeSwapCandidates must be boolean');
  }

  if (!Number.isInteger(maxWallets) || maxWallets < 1 || maxWallets > 10) {
    throw new Error('maxWallets must be between 1 and 10');
  }

  const candidates = latestEligibleCandidates(database, maxWallets);
  const results = [];

  for (const candidate of candidates) {
    try {
      results.push(await auditWalletHistory({
        database,
        walletAddress: candidate.address,
        discoveryRunId: candidate.discovery_run_id,
        pageSize,
        maxPages,
        maxTransactions,
        decodeSwapCandidates
      }));
    } catch (error) {
      results.push({
        walletAddress: candidate.address,
        status: 'INCOMPLETE',
        error: String(error?.message || error)
      });
    }
  }

  return {
    walletsSelected: candidates.length,
    walletsAudited: results.length,
    results
  };
}
