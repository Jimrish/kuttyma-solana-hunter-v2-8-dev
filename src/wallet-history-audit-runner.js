import Database from 'better-sqlite3';
import {
  validateWalletAddress
} from './helius-provider.js';
import {
  discoverTokenAccounts
} from './token-account-discovery.js';
import {
  fetchWalletSignatureHistory
} from './history-pagination.js';
import {
  fetchWalletTransactions
} from './transaction-batch.js';
import {
  analyzeAndStoreTransaction
} from './transaction-analysis-service.js';
import {
  auditWalletHistory
} from './wallet-history-auditor.js';

export const AUDIT_LIMITS = Object.freeze({
  maxAddresses: 500,
  maxAddressesPerInvocation: 20,
  maxPagesPerAddress: 20,
  maxSignaturesPerAddress: 2000,
  transactionBatchSize: 200,
  maxBatchesPerInvocation: 5,
  maxRetries: 3
});

export function initializeWalletAuditDatabase(database) {
  database.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS audit_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
      discovery_complete INTEGER NOT NULL DEFAULT 0,
      address_limit_reached INTEGER NOT NULL DEFAULT 0,
      discovered_account_count INTEGER NOT NULL DEFAULT 0,
      limits_json TEXT NOT NULL,
      report_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      signature_count INTEGER NOT NULL DEFAULT 0,
      pages_fetched INTEGER NOT NULL DEFAULT 0,
      complete_pagination INTEGER NOT NULL DEFAULT 0,
      termination_reason TEXT,
      error_message TEXT,
      before_cursor TEXT,
      UNIQUE(run_id, address),
      FOREIGN KEY(run_id) REFERENCES audit_runs(id)
        ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_signatures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      signature TEXT NOT NULL,
      slot INTEGER,
      block_time INTEGER,
      source_addresses_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      transaction_json TEXT,
      retrieval_attempts INTEGER NOT NULL DEFAULT 0,
      analysis_status TEXT NOT NULL DEFAULT 'PENDING',
      analysis_attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      UNIQUE(run_id, signature),
      FOREIGN KEY(run_id) REFERENCES audit_runs(id)
        ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_audit_signatures_pending
      ON audit_signatures(run_id, status, retrieval_attempts);

    CREATE INDEX IF NOT EXISTS idx_audit_analysis_pending
      ON audit_signatures(run_id, analysis_status, analysis_attempts);

    CREATE TABLE IF NOT EXISTS transaction_analysis (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_address TEXT NOT NULL,
      signature TEXT NOT NULL,
      slot INTEGER,
      block_time INTEGER,
      analyzer_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
      jupiter_status TEXT NOT NULL DEFAULT 'NOT_ANALYZED',
      candidate_type TEXT,
      confidence TEXT NOT NULL DEFAULT 'NONE',
      verified_trade INTEGER NOT NULL DEFAULT 0,
      historical_coverage_verified INTEGER NOT NULL DEFAULT 0,
      analysis_version TEXT NOT NULL DEFAULT '1',
      rejection_reason TEXT,
      analyzed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      classification TEXT,
      latest_run_id INTEGER,
      analyzer_version TEXT,
      decoder_version TEXT,
      UNIQUE(wallet_address, signature)
    );

    CREATE TABLE IF NOT EXISTS transaction_analysis_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      analysis_id INTEGER NOT NULL,
      run_number INTEGER NOT NULL,
      run_status TEXT NOT NULL DEFAULT 'COMPLETED',
      classification TEXT NOT NULL DEFAULT 'NO_CANDIDATE',
      analyzer_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
      jupiter_status TEXT NOT NULL DEFAULT 'NOT_ANALYZED',
      candidate_type TEXT,
      confidence TEXT NOT NULL DEFAULT 'NONE',
      rejection_reason TEXT,
      error_message TEXT,
      analyzer_version TEXT NOT NULL,
      decoder_version TEXT NOT NULL,
      verified_trade INTEGER NOT NULL DEFAULT 0,
      historical_coverage_verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(analysis_id, run_number),
      FOREIGN KEY(analysis_id) REFERENCES transaction_analysis(id)
        ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transaction_analysis_run_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      analysis_run_id INTEGER NOT NULL,
      evidence_type TEXT NOT NULL,
      mint TEXT,
      decimals INTEGER,
      amount_raw TEXT,
      direction TEXT,
      account_index INTEGER,
      account_index_before INTEGER,
      account_index_after INTEGER,
      program_id TEXT,
      instruction_index INTEGER,
      evidence_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(analysis_run_id)
        REFERENCES transaction_analysis_runs(id)
        ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transaction_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      analysis_id INTEGER NOT NULL,
      evidence_type TEXT NOT NULL,
      mint TEXT,
      decimals INTEGER,
      amount_raw TEXT,
      direction TEXT,
      account_index INTEGER,
      program_id TEXT,
      instruction_index INTEGER,
      evidence_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(analysis_id) REFERENCES transaction_analysis(id)
        ON DELETE CASCADE
    );
  `);

  const addressColumns = database.pragma('table_info(audit_addresses)');
  if (!addressColumns.some(column => column.name === 'before_cursor')) {
    database.exec('ALTER TABLE audit_addresses ADD COLUMN before_cursor TEXT');
  }

  return database;
}

export function openWalletAuditDatabase(
  file = './data/wallet-history-audit.sqlite'
) {
  const database = new Database(file);
  database.pragma('journal_mode = WAL');
  database.pragma('busy_timeout = 5000');
  return initializeWalletAuditDatabase(database);
}

function parseJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export async function runWalletHistoryAudit({
  walletAddress,
  database,
  runId = null,
  limits = {},
  dependencies = {}
} = {}) {
  if (!validateWalletAddress(walletAddress)) {
    throw new Error('Invalid wallet address');
  }

  if (!database?.prepare || !database?.transaction) {
    throw new Error('Isolated audit SQLite database is required');
  }

  const config = {
    ...AUDIT_LIMITS,
    ...limits
  };

  for (const key of Object.keys(AUDIT_LIMITS)) {
    if (
      !Number.isInteger(config[key]) ||
      config[key] < 1
    ) {
      throw new Error(`Invalid audit limit: ${key}`);
    }
  }

  if (
    config.maxAddresses > 5000 ||
    config.maxAddressesPerInvocation > 100 ||
    config.maxPagesPerAddress > 1000 ||
    config.maxSignaturesPerAddress > 100000 ||
    config.transactionBatchSize > 200
  ) {
    throw new Error('Audit safety limit exceeded');
  }

  const discover =
    dependencies.discoverAccounts || discoverTokenAccounts;
  const paginate =
    dependencies.fetchSignatures || fetchWalletSignatureHistory;
  const retrieve =
    dependencies.fetchTransactions || fetchWalletTransactions;
  const analyze =
    dependencies.analyze || analyzeAndStoreTransaction;

  let run;

  if (runId === null) {
    const result = database.prepare(`
      INSERT INTO audit_runs (
        wallet_address, limits_json
      ) VALUES (?, ?)
    `).run(walletAddress, JSON.stringify(config));

    runId = Number(result.lastInsertRowid);
  }

  run = database.prepare(`
    SELECT * FROM audit_runs WHERE id = ?
  `).get(runId);

  if (!run || run.wallet_address !== walletAddress) {
    throw new Error('Audit run does not belong to this wallet');
  }

  if (run.status === 'COMPLETED') {
    return {
      runId,
      status: run.status,
      report: parseJson(run.report_json, null),
      resumed: true
    };
  }

  // Stage 1: Discover addresses once and persist them.
  if (run.discovery_complete === 0 || run.address_limit_reached === 1) {
    let discovery;

    try {
      discovery = await discover(walletAddress);

      if (
        !discovery ||
        discovery.owner !== walletAddress ||
        !Array.isArray(discovery.accounts)
      ) {
        throw new Error('Invalid token-account discovery response');
      }
    } catch (error) {
      database.prepare(`
        UPDATE audit_runs
        SET status = 'DISCOVERY_FAILED',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(runId);

      throw error;
    }

    const addresses = [
      walletAddress,
      ...discovery.accounts.map(x => x.accountAddress)
    ];

    const uniqueAddresses = [...new Set(addresses)];
    const addressLimitReached =
      uniqueAddresses.length > config.maxAddresses;

    const selected = uniqueAddresses.slice(0, config.maxAddresses);

    const insertAddress = database.prepare(`
      INSERT OR IGNORE INTO audit_addresses (
        run_id, address
      ) VALUES (?, ?)
    `);

    const saveDiscovery = database.transaction(() => {
      for (const address of selected) {
        insertAddress.run(runId, address);
      }

      database.prepare(`
        UPDATE audit_runs
        SET discovery_complete = 1,
            address_limit_reached = ?,
            discovered_account_count = ?,
            status = 'IN_PROGRESS',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        addressLimitReached ? 1 : 0,
        discovery.accounts.length,
        runId
      );
    });

    saveDiscovery();
  }
  run = database.prepare('SELECT * FROM audit_runs WHERE id = ?').get(runId);

  // Stage 2: Paginate each discovered address.
  const pendingAddresses = database.prepare(`
    SELECT * FROM audit_addresses
    WHERE run_id = ? AND status IN ('PENDING', 'INCOMPLETE')
    ORDER BY id
    LIMIT ?
  `).all(runId, config.maxAddressesPerInvocation);

  for (const item of pendingAddresses) {
    try {
      const history = await paginate(item.address, {
        pageSize: 100,
        maxPages: config.maxPagesPerAddress,
        maxSignatures: config.maxSignaturesPerAddress,
        before: item.before_cursor || undefined
      });

      if (!history || !Array.isArray(history.signatures)) {
        throw new Error('Invalid pagination response');
      }

      const saveSignature = database.prepare(`
        INSERT OR IGNORE INTO audit_signatures (
          run_id, signature, slot, block_time,
          source_addresses_json
        ) VALUES (?, ?, ?, ?, ?)
      `);

      const updateSources = database.prepare(`
        UPDATE audit_signatures
        SET source_addresses_json = ?
        WHERE run_id = ? AND signature = ?
      `);

      const savePage = database.transaction(() => {
        for (const item of history.signatures) {
          if (typeof item.signature !== 'string') continue;

          const existing = database.prepare(`
            SELECT source_addresses_json
            FROM audit_signatures
            WHERE run_id = ? AND signature = ?
          `).get(runId, item.signature);

          if (!existing) {
            saveSignature.run(
              runId,
              item.signature,
              item.slot ?? null,
              item.blockTime ?? null,
              JSON.stringify([item.address || item.sourceAddress || ''])
            );
          } else {
            const sources = parseJson(
              existing.source_addresses_json, []
            );

            if (!sources.includes(item.address)) {
              sources.push(item.address);
            }

            updateSources.run(
              JSON.stringify(sources),
              runId,
              item.signature
            );
          }
        }

        database.prepare(`
          UPDATE audit_addresses
          SET status = ?,
              signature_count = signature_count + ?,
              pages_fetched = pages_fetched + ?,
              complete_pagination = ?,
              termination_reason = ?,
              error_message = ?,
              before_cursor = COALESCE(?, before_cursor)
          WHERE id = ?
        `).run(
          history.completePagination ? 'COMPLETE' : 'INCOMPLETE',
          history.signatureCount ?? history.signatures.length,
          history.pagesFetched ?? 0,
          history.completePagination ? 1 : 0,
          history.terminationReason ?? 'UNKNOWN',
          history.errorMessage ?? null,
          history.nextCursor ?? null,
          item.id
        );
      });

      savePage();
    } catch (error) {
      database.prepare(`
        UPDATE audit_addresses
        SET status = 'INCOMPLETE',
            complete_pagination = 0,
            termination_reason = 'RPC_ERROR',
            error_message = ?
        WHERE id = ?
      `).run(String(error.message || error), item.id);
    }
  }

  // Stage 3: Retrieve transactions in bounded batches.
  let batchesProcessed = 0;

  while (batchesProcessed < config.maxBatchesPerInvocation) {
    const pending = database.prepare(`
      SELECT signature
      FROM audit_signatures
      WHERE run_id = ?
        AND status IN ('PENDING', 'RPC_ERROR')
        AND retrieval_attempts < ?
      ORDER BY id
      LIMIT ?
    `).all(
      runId,
      config.maxRetries,
      config.transactionBatchSize
    );

    if (pending.length === 0) break;

    const signatures = pending.map(x => x.signature);
    batchesProcessed++;

    try {
      const report = await retrieve(signatures, {
        maxTransactions: config.transactionBatchSize
      });

      const update = database.prepare(`
        UPDATE audit_signatures
        SET status = ?,
            transaction_json = ?,
            retrieval_attempts = retrieval_attempts + 1,
            error_message = ?
        WHERE run_id = ? AND signature = ?
      `);

      const saveBatch = database.transaction(() => {
        for (const record of report.records || []) {
          const valid =
            record.status === 'RETRIEVED' &&
            record.transaction?.transaction?.signatures?.[0] ===
              record.signature;

          update.run(
            valid ? 'RETRIEVED' : record.status,
            valid ? JSON.stringify(record.transaction) : null,
            record.error ?? null,
            runId,
            record.signature
          );
        }
      });

      saveBatch();
    } catch (error) {
      const fail = database.prepare(`
        UPDATE audit_signatures
        SET status = 'RPC_ERROR',
            retrieval_attempts = retrieval_attempts + 1,
            error_message = ?
        WHERE run_id = ? AND signature = ?
      `);

      const saveErrors = database.transaction(() => {
        for (const signature of signatures) {
          fail.run(String(error.message || error), runId, signature);
        }
      });

      saveErrors();
    }
  }

  // Stage 4: Analyze every retrieved transaction not yet analyzed.
  const pendingAnalysis = database.prepare(`
    SELECT signature, transaction_json
    FROM audit_signatures
    WHERE run_id = ?
      AND status = 'RETRIEVED'
      AND analysis_status IN ('PENDING', 'ERROR')
      AND analysis_attempts < ?
    ORDER BY id
  `).all(runId, config.maxRetries);

  for (const item of pendingAnalysis) {
    try {
      const tx = JSON.parse(item.transaction_json);

      analyze({
        tx,
        walletAddress,
        database
      });

      database.prepare(`
        UPDATE audit_signatures
        SET analysis_status = 'COMPLETED',
            analysis_attempts = analysis_attempts + 1,
            error_message = NULL
        WHERE run_id = ? AND signature = ?
      `).run(runId, item.signature);
    } catch (error) {
      database.prepare(`
        UPDATE audit_signatures
        SET analysis_status = 'ERROR',
            analysis_attempts = analysis_attempts + 1,
            error_message = ?
        WHERE run_id = ? AND signature = ?
      `).run(
        String(error.message || error),
        runId,
        item.signature
      );
    }
  }

  // Stage 5: Reconstruct the audit report from persisted evidence.
  const addresses = database.prepare(`
    SELECT * FROM audit_addresses
    WHERE run_id = ? ORDER BY id
  `).all(runId);

  const signatures = database.prepare(`
    SELECT * FROM audit_signatures
    WHERE run_id = ? ORDER BY id
  `).all(runId);

  const retrievedRecords = signatures.map(item => ({
    signature: item.signature,
    status: item.status,
    transaction: item.transaction_json
      ? parseJson(item.transaction_json, null)
      : null
  }));

  const analysisRecords = database.prepare(`
    SELECT
      a.wallet_address AS walletAddress,
      a.signature,
      r.run_status AS runStatus,
      r.classification,
      a.verified_trade AS verifiedTrade
    FROM transaction_analysis a
    JOIN transaction_analysis_runs r
      ON r.id = a.latest_run_id
    JOIN audit_signatures s
      ON s.run_id = ?
      AND s.signature = a.signature
      AND s.status = 'RETRIEVED'
    WHERE a.wallet_address = ?
  `).all(runId, walletAddress).map(item => ({
    ...item,
    verification: {}
  }));

  const retrievedCount = signatures.filter(
    x => x.status === 'RETRIEVED'
  ).length;

  const missingCount = signatures.filter(
    x => x.status === 'MISSING_TRANSACTION'
  ).length;

  const errorCount = signatures.filter(
    x => x.status === 'RPC_ERROR'
  ).length;

  const invalidCount = signatures.filter(
    x => x.status === 'INVALID_OR_DUPLICATE_SIGNATURE'
  ).length;

  const allAddressesComplete =
    addresses.length > 0 &&
    addresses.every(x =>
      x.complete_pagination === 1 &&
      x.termination_reason === 'END_OF_AVAILABLE_SIGNATURES'
    );

  const allTransactionsRetrieved =
    signatures.length === retrievedCount;

  const allTransactionsAnalyzed =
    signatures
      .filter(x => x.status === 'RETRIEVED')
      .every(x => x.analysis_status === 'COMPLETED');

  const collection = {
    walletAddress,
    collectionComplete:
      run.discovery_complete === 1 &&
      run.address_limit_reached === 0 &&
      allAddressesComplete &&
      allTransactionsRetrieved &&
      allTransactionsAnalyzed,
    tokenAccountsDiscovered: Number(run.discovered_account_count) || 0,
    addressesSelected: addresses.length,
    addressLimitReached: run.address_limit_reached === 1,
    signaturesDiscovered: signatures.length,
    addressReports: addresses.map(x => ({
      address: x.address,
      signatureCount: x.signature_count,
      pagesFetched: x.pages_fetched,
      completePagination: x.complete_pagination === 1,
      terminationReason: x.termination_reason
    })),
    failures: addresses
      .filter(x => Boolean(x.error_message))
      .map(x => ({
        stage: 'SIGNATURE_PAGINATION',
        address: x.address,
        error: x.error_message
      })),
    transactions: {
      requested: signatures.length,
      retrieved: retrievedCount,
      missing: missingCount,
      errors: errorCount,
      invalid: invalidCount,
      limitReached: false,
      records: retrievedRecords
    }
  };

  const report = auditWalletHistory({
    walletAddress,
    collection,
    analysisRecords
  });

  const outstanding =
    signatures.some(x =>
      ['PENDING', 'RPC_ERROR'].includes(x.status) &&
      x.retrieval_attempts < config.maxRetries
    ) ||
    signatures.some(x =>
      x.status === 'RETRIEVED' &&
      ['PENDING', 'ERROR'].includes(x.analysis_status) &&
      x.analysis_attempts < config.maxRetries
    ) ||
    addresses.some(x => x.status !== 'COMPLETE');

  const finalStatus = outstanding
    ? 'IN_PROGRESS'
    : 'AUDIT_PENDING';

  database.prepare(`
    UPDATE audit_runs
    SET status = ?,
        report_json = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(finalStatus, JSON.stringify(report), runId);

  return {
    runId,
    status: finalStatus,
    batchesProcessed,
    addressesProcessed: addresses.length,
    signaturesDiscovered: signatures.length,
    transactionsRetrieved: retrievedCount,
    transactionsAnalyzed: signatures.filter(
      x => x.analysis_status === 'COMPLETED'
    ).length,
    report,
    resumed: true
  };
}
