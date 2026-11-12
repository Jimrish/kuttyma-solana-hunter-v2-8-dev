import { openSmartMoneyDatabase } from './database.js';
import { discoverWalletCandidates } from './wallet-discovery.js';

const db = openSmartMoneyDatabase('./data/smart-money.sqlite');

try {
  console.log('Starting bounded Smart Money discovery...');
  console.log('Network: Solana Mainnet');
  console.log('Mode: READ ONLY');
  console.log('Programs: 9');
  console.log('Maximum signatures per program: 10');
  console.log('Maximum unique transactions: 90');

  const report = await discoverWalletCandidates({
    database: db,
    maxSignaturesPerProgram: 10,
    maxTotalTransactions: 90
  });

  const uniqueWallets = db.prepare(`
    SELECT COUNT(*) AS total FROM wallet_candidates
  `).get().total;

  const pendingWallets = db.prepare(`
    SELECT COUNT(*) AS total
    FROM wallet_candidates
    WHERE status IN ('DISCOVERED', 'PENDING_AUDIT')
  `).get().total;

  console.log('\n========== DISCOVERY REPORT ==========');
  console.log('Run ID:', report.runId);
  console.log('Run status:', report.status);
  console.log('Signatures collected:', report.signaturesCollected);
  console.log('Transactions retrieved:', report.transactionsRetrieved);
  console.log('Candidate sightings:', report.candidatesDiscovered);
  console.log('Unique wallets in database:', uniqueWallets);
  console.log('Pending audit wallets:', pendingWallets);
  console.log('Signature errors:', report.signatureErrors);
  console.log('Transaction errors:', report.transactionErrors);
  console.log('Historical coverage verified:', report.historicalCoverageVerified);
  console.log('Protocol identity verified:', report.protocolIdentityVerified);
  console.log('Automatic qualification:', report.automaticQualification);

  console.log('\nDatabase: ./data/smart-money.sqlite');
} catch (error) {
  console.error('Discovery failed:', error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
