import {
  getWalletSignatures,
  getTransaction
} from '../helius-provider.js';

import { DEX_REGISTRY } from '../dex-registry.js';
import { extractDexTraderCandidates } from './candidate-extractor.js';

export async function discoverWalletCandidates({
  database,
  registry = DEX_REGISTRY,
  maxSignaturesPerProgram = 10,
  maxTotalTransactions = 90,
  fetchSignatures = getWalletSignatures,
  fetchTransaction = getTransaction
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid Smart Money database required');
  }

  if (
    !Number.isInteger(maxSignaturesPerProgram) ||
    maxSignaturesPerProgram < 1 ||
    maxSignaturesPerProgram > 100 ||
    !Number.isInteger(maxTotalTransactions) ||
    maxTotalTransactions < 1 ||
    maxTotalTransactions > 500
  ) {
    throw new Error('Invalid discovery limits');
  }

  const run = database.prepare(`
    INSERT INTO discovery_runs (status, source_scope)
    VALUES ('RUNNING', 'REGISTERED_DEX_PROGRAMS_PROVISIONAL')
  `).run();

  const runId = Number(run.lastInsertRowid);
  const signatures = new Map();
  let signatureErrors = 0;
  let transactionErrors = 0;
  let transactionsRetrieved = 0;
  let candidatesDiscovered = 0;

  try {
    for (const entry of registry) {
      try {
        const rows = await fetchSignatures(entry.programId, {
          limit: maxSignaturesPerProgram
        });

        for (const row of rows || []) {
          if (row.status !== 'SUCCESS' || !row.signature) continue;

          if (!signatures.has(row.signature)) {
            signatures.set(row.signature, true);
          }

          if (signatures.size >= maxTotalTransactions) break;
        }
      } catch {
        signatureErrors++;
      }

      if (signatures.size >= maxTotalTransactions) break;
    }

    const insertCandidate = database.prepare(`
      INSERT INTO wallet_candidates (address, status)
      VALUES (?, 'DISCOVERED')
      ON CONFLICT(address) DO NOTHING
    `);

    const insertSource = database.prepare(`
      INSERT OR IGNORE INTO wallet_candidate_sources (
        wallet_address,
        discovery_run_id,
        source_type,
        source_reference,
        metadata_json
      )
      VALUES (?, ?, 'DEX_PROGRAM_TRANSACTION', ?, ?)
    `);

    const incrementDiscovery = database.prepare(`
      UPDATE wallet_candidates
      SET discovery_count = discovery_count + 1,
          last_seen_at = CURRENT_TIMESTAMP
      WHERE address = ?
    `);

    const saveCandidates = database.transaction(items => {
      for (const item of items) {
        const candidateInsert = insertCandidate.run(
          item.walletAddress
        );

        const sourceInsert = insertSource.run(
          item.walletAddress,
          runId,
          item.signature,
          JSON.stringify({
            matchedPrograms: item.matchedPrograms,
            tokenMovements: item.tokenMovements,
            protocolIdentity: 'NOT_INDEPENDENTLY_CONFIRMED',
            tradeVerified: false
          })
        );

        if (
          candidateInsert.changes === 0 &&
          sourceInsert.changes > 0
        ) {
          incrementDiscovery.run(item.walletAddress);
        }

        candidatesDiscovered++;
      }
    });

    for (const signature of signatures.keys()) {
      try {
        const tx = await fetchTransaction(signature);

        if (!tx) {
          transactionErrors++;
          continue;
        }

        transactionsRetrieved++;

        const result = extractDexTraderCandidates(
          tx,
          registry.map(item => item.programId)
        );

        if (result.candidates?.length) {
          saveCandidates(result.candidates);
        }
      } catch {
        transactionErrors++;
      }
    }

    const status = 'PARTIAL';

    const coverage = {
      registryPrograms: registry.length,
      signaturesCollected: signatures.size,
      transactionsRetrieved,
      candidatesDiscovered,
      signatureErrors,
      transactionErrors,
      boundedScan: true,
      historicalCoverageVerified: false,
      protocolIdentityVerified: false,
      automaticQualification: false,
      reason: 'Limited recent sample; protocol identity and wallet history remain unverified'
    };

    database.prepare(`
      UPDATE discovery_runs
      SET status = ?,
          finished_at = CURRENT_TIMESTAMP,
          coverage_json = ?
      WHERE id = ?
    `).run(status, JSON.stringify(coverage), runId);

    return {
      runId,
      status,
      ...coverage
    };
  } catch (error) {
    database.prepare(`
      UPDATE discovery_runs
      SET status = 'FAILED',
          finished_at = CURRENT_TIMESTAMP,
          error_message = ?
      WHERE id = ?
    `).run(String(error.message || error), runId);

    throw error;
  }
}
