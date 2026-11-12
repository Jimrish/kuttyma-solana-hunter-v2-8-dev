import {
  openWalletAuditDatabase,
  runWalletHistoryAudit
} from './wallet-history-audit-runner.js';

const walletAddress = process.argv[2];
const resumeRunId = process.argv[3] || null;

if (!walletAddress) {
  console.error(
    'Usage: node src/run-wallet-history-audit.js <SOLANA_WALLET> [RUN_ID]'
  );
  process.exit(1);
}

const dbFile = './data/wallet-history-audit.sqlite';
const database = openWalletAuditDatabase(dbFile);

try {
  console.log('========== WALLET HISTORY AUDIT ==========');
  console.log('Wallet:', walletAddress);
  console.log('Database:', dbFile);
  console.log('Mode: READ ONLY');
  console.log('Trading: DISABLED');
  console.log('Signing: DISABLED');

  const result = await runWalletHistoryAudit({
    walletAddress,
    database,
    runId: resumeRunId,
    limits: {
      maxAddresses: 500,
      maxAddressesPerInvocation: 40,
      maxPagesPerAddress: 20,
      maxSignaturesPerAddress: 2000,
      transactionBatchSize: 200,
      maxBatchesPerInvocation: 3,
      maxRetries: 3
    }
  });

  console.log('\n========== AUDIT RESULT ==========');
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('AUDIT ERROR:', error.message);
  process.exitCode = 1;
} finally {
  database.close();
}
