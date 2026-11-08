import { verifyDexRegistry } from './dex-onchain-verifier.js';

const report = await verifyDexRegistry();

console.log('\n===== DEX MAINNET VERIFICATION =====');
console.log(JSON.stringify({
  network: report.network,
  checked: report.checked,
  verified: report.verified,
  rejected: report.rejected,
  notFound: report.notFound,
  errors: report.errors
}, null, 2));

console.log('\n===== SAFETY =====');
console.log('Live trading: DISABLED');
console.log('Transaction signing: DISABLED');
console.log('Automatic DEX activation: DISABLED');
