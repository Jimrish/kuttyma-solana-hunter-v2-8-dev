import { inspectDexDeployments } from './dex-deployment-inspector.js';

console.log('Starting read-only Solana DEX deployment inspection.');

const report = await inspectDexDeployments();

console.log('\n===== DEPLOYMENT INSPECTION SUMMARY =====');
console.log(JSON.stringify({
  network: report.network,
  checked: report.checked,
  deploymentVerified: report.deploymentVerified,
  rejected: report.rejected,
  notFound: report.notFound,
  invalidData: report.invalidData,
  rpcErrors: report.rpcErrors,
  pending: report.pending,
  automaticActivation: false
}, null, 2));

console.log('\n===== INDIVIDUAL PROGRAM RESULTS =====');

for (const item of report.results) {
  console.log(JSON.stringify({
    name: item.name,
    programId: item.programId,
    deploymentStatus: item.deploymentStatus,
    protocolIdentityStatus: item.protocolIdentityStatus,
    deploymentSlot: item.deploymentSlot,
    upgradeAuthority: item.upgradeAuthority,
    immutable: item.immutable,
    retryable: item.retryable,
    error: item.error
  }));
}

console.log('\nLive trading: DISABLED');
console.log('Transaction signing: DISABLED');
console.log('Automatic activation: DISABLED');
