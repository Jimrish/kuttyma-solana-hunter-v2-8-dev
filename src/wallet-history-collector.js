import { validateWalletAddress } from './helius-provider.js';
import { discoverTokenAccounts } from './token-account-discovery.js';
import { fetchWalletSignatureHistory } from './history-pagination.js';
import { fetchWalletTransactions } from './transaction-batch.js';


function validateTransactionReport(report, requestedSignatures) {
  if (!report || !Array.isArray(report.records)) return false;

  const counts = ['requested', 'retrieved', 'missing', 'errors', 'invalid'];

  for (const key of counts) {
    if (!Number.isInteger(report[key]) || report[key] < 0) return false;
  }

  if (report.requested !== requestedSignatures.length) return false;
  if (report.records.length !== requestedSignatures.length) return false;
  if (report.retrieved !== requestedSignatures.length) return false;
  if (report.missing !== 0 || report.errors !== 0 || report.invalid !== 0) return false;
  if (report.limitReached !== false || report.retrievalComplete !== true) return false;

  const expected = new Set(requestedSignatures);
  const seen = new Set();

  for (const record of report.records) {
    if (!record || record.status !== 'RETRIEVED') return false;
    if (typeof record.signature !== 'string') return false;
    if (!expected.has(record.signature) || seen.has(record.signature)) return false;
    if (!record.transaction) return false;
    seen.add(record.signature);
  }

  return seen.size === expected.size;
}

export const COLLECTOR_LIMITS = Object.freeze({
  maxAddresses: 20,
  maxPagesPerAddress: 2,
  maxSignaturesPerAddress: 200,
  maxTransactions: 200
});

export async function collectWalletHistory(
  walletAddress,
  dependencies = {},
  limits = COLLECTOR_LIMITS
) {
  if (!validateWalletAddress(walletAddress)) {
    throw new Error('Invalid wallet address');
  }

  const discover = dependencies.discoverAccounts || discoverTokenAccounts;
  const paginate = dependencies.fetchSignatures || fetchWalletSignatureHistory;
  const retrieve = dependencies.fetchTransactions || fetchWalletTransactions;

  const failures = [];
  const addressReports = [];
  const signatureMap = new Map();

  let accounts = [];
  let addressLimitReached = false;
  let accountDiscoveryComplete = true;

  try {
    const discovery = await discover(walletAddress);
    accounts = discovery.accounts || [];

    if (discovery.owner !== walletAddress) {
      throw new Error('Token-account discovery owner mismatch');
    }
  } catch (error) {
    accountDiscoveryComplete = false;
    failures.push({
      stage: 'TOKEN_ACCOUNT_DISCOVERY',
      error: String(error.message || error)
    });
  }

  const discoveredAddresses = [
    walletAddress,
    ...accounts.map(account => account.accountAddress)
  ];

  const uniqueAddresses = [...new Set(discoveredAddresses)];

  if (uniqueAddresses.length > limits.maxAddresses) {
    addressLimitReached = true;
    failures.push({
      stage: 'ADDRESS_LIMIT',
      error: 'Some token accounts were excluded by the address safety limit'
    });
  }

  const selectedAddresses = uniqueAddresses.slice(0, limits.maxAddresses);

  for (const address of selectedAddresses) {
    try {
      const history = await paginate(address, {
        pageSize: 100,
        maxPages: limits.maxPagesPerAddress,
        maxSignatures: limits.maxSignaturesPerAddress
      });

      addressReports.push({
        address,
        signatureCount: history.signatureCount,
        pagesFetched: history.pagesFetched,
        completePagination: history.completePagination,
        terminationReason: history.terminationReason
      });

      if (!history.completePagination) {
        failures.push({
          stage: 'SIGNATURE_PAGINATION',
          address,
          error: history.terminationReason
        });
      }

      for (const item of history.signatures || []) {
        const signature = item.signature;

        if (!signatureMap.has(signature)) {
          signatureMap.set(signature, {
            ...item,
            sourceAddresses: [address]
          });
        } else {
          signatureMap.get(signature).sourceAddresses.push(address);
        }
      }
    } catch (error) {
      failures.push({
        stage: 'SIGNATURE_PAGINATION',
        address,
        error: String(error.message || error)
      });

      addressReports.push({
        address,
        completePagination: false,
        terminationReason: 'RPC_ERROR'
      });
    }
  }

  const signatures = [...signatureMap.values()].sort(
    (a, b) => (b.slot || 0) - (a.slot || 0)
  );

  let transactionReport = {
    requested: 0,
    retrieved: 0,
    missing: 0,
    errors: 0,
    invalid: 0,
    limitReached: false,
    records: [],
    retrievalComplete: false
  };

  let transactionReportValid = false;

  try {
    transactionReport = await retrieve(
      signatures.map(item => item.signature),
      { maxTransactions: limits.maxTransactions }
    );

    transactionReportValid = validateTransactionReport(
      transactionReport,
      signatures.map(item => item.signature)
    );

    if (!transactionReportValid) {
      failures.push({
        stage: 'TRANSACTION_RETRIEVAL',
        error: 'Transaction report failed independent completeness validation'
      });
    }
  } catch (error) {
    failures.push({
      stage: 'TRANSACTION_RETRIEVAL',
      error: String(error.message || error)
    });
  }

  const collectionComplete =
    accountDiscoveryComplete &&
    !addressLimitReached &&
    failures.length === 0 &&
    addressReports.length === uniqueAddresses.length &&
    addressReports.every(item => item.completePagination === true) &&
    transactionReportValid;

  return {
    walletAddress,
    status: collectionComplete
      ? 'COLLECTION_COMPLETE_NOT_AUDITED'
      : 'INCOMPLETE',

    tokenAccountsDiscovered: accounts.length,
    addressesSelected: selectedAddresses.length,
    addressLimitReached,

    signaturesDiscovered: signatures.length,
    addressReports,

    transactions: {
      requested: transactionReport.requested,
      retrieved: transactionReport.retrieved,
      missing: transactionReport.missing,
      errors: transactionReport.errors,
      invalid: transactionReport.invalid,
      limitReached: transactionReport.limitReached,
      records: transactionReport.records
    },

    failures,

    collectionComplete,
    historicalCoverageVerified: false,
    qualifiedForWalletRanking: false
  };
}
