import {
  getWalletSignatures,
  getTransaction
} from './helius-provider.js';

const address = '11111111111111111111111111111111';

try {
  const signatures = await getWalletSignatures(address, { limit: 2 });

  if (!signatures.length) {
    console.log('No signatures available for transaction test.');
    process.exit(0);
  }

  const successful = signatures.find(x => x.status === 'SUCCESS');

  if (!successful) {
    console.log('No successful transaction available.');
    process.exit(0);
  }

  const tx = await getTransaction(successful.signature);

  if (!tx) {
    console.log('Transaction not available from RPC.');
    process.exit(1);
  }

  const meta = tx.meta || {};

  console.log('Transaction retrieval: SUCCESS');
  console.log('Slot:', tx.slot);
  console.log('Transaction version:', tx.version ?? 'legacy');
  console.log('Execution error:', meta.err ? 'FAILED' : 'NONE');
  console.log('Network fee (lamports):', meta.fee ?? 'N/A');
  console.log('Pre-token balances:', meta.preTokenBalances?.length ?? 0);
  console.log('Post-token balances:', meta.postTokenBalances?.length ?? 0);
  console.log('Log messages available:', Array.isArray(meta.logMessages));
  console.log('Live transaction execution: DISABLED');
} catch (error) {
  console.log('Transaction test failed:', error.message);
  process.exitCode = 1;
}
