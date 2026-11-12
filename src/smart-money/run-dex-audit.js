import { openSmartMoneyDatabase } from './database.js';
import { auditDexRegistry } from './dex-registry-auditor.js';

const database = openSmartMoneyDatabase('./data/smart-money.sqlite');

try {
  console.log('Starting read-only Solana DEX registry audit...');

  const report = await auditDexRegistry({ database });

  console.log('\n========== DEX AUDIT REPORT ==========');
  console.log('Programs checked:', report.checked);
  console.log('Pending:', report.pending);
  console.log('Rejected:', report.rejected);
  console.log('Verified:', report.verified);
  console.log('Automatic activation:', report.automaticActivation);

  console.log('\nIndividual results:');
  for (const item of report.results) {
    console.log(`${item.name}: ${item.status} (${item.evidence.rpcStatus})`);
  }

  console.log('\nDatabase: ./data/smart-money.sqlite');
} catch (error) {
  console.error('DEX audit failed:', error.message);
  process.exitCode = 1;
} finally {
  database.close();
}
