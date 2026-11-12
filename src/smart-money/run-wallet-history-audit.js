import { openSmartMoneyDatabase } from './database.js';
import { auditDiscoveredWallets } from './wallet-history-auditor.js';

const database = openSmartMoneyDatabase('./data/smart-money.sqlite');

try {
  console.log('Starting Smart Money decoder pilot...');
  console.log('Mode: READ ONLY');
  console.log('Wallet limit: 1');
  console.log('Maximum signatures per wallet: 10');
  console.log('Swap candidate decoding: ENABLED');
  console.log('Automatic qualification: DISABLED');

  const report = await auditDiscoveredWallets({
    database,
    maxWallets: 1,
    pageSize: 10,
    maxPages: 1,
    maxTransactions: 10,
    decodeSwapCandidates: true
  });

  console.log('\n========== DECODER PILOT REPORT ==========');
  console.log('Wallets selected:', report.walletsSelected);
  console.log('Wallets audited:', report.walletsAudited);

  for (const item of report.results) {
    console.log('\nWallet:', item.walletAddress);
    console.log('Audit ID:', item.auditId ?? 'N/A');
    console.log('Status:', item.status);
    console.log('Signatures:', item.signaturesDiscovered ?? 0);
    console.log('Retrieved:', item.transactionsRetrieved ?? 0);
    console.log('Swap candidates recorded:', item.swapCandidatesRecorded ?? 0);
    console.log('Swap candidates skipped:', item.swapCandidatesSkipped ?? 0);
    console.log('Decoder errors:', item.swapDecoderErrors ?? 0);
    console.log('Skip reasons:', JSON.stringify(item.swapSkipReasons ?? {}));
    console.log('History complete:', item.historyCoverageComplete ?? false);
  }

  console.log('\nAutomatic qualification: DISABLED');
  console.log('Live trading: DISABLED');
  console.log('Transaction signing: DISABLED');
  console.log('Paper entries: UNCHANGED');
} catch (error) {
  console.error('Decoder pilot failed:', error.message);
  process.exitCode = 1;
} finally {
  database.close();
}
