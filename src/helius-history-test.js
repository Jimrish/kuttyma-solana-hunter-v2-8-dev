import {
  getWalletSignatures,
  validateWalletAddress
} from './helius-provider.js';

const address = '11111111111111111111111111111111';

try {
  console.log('Address validation:', validateWalletAddress(address));

  const signatures = await getWalletSignatures(address, { limit: 2 });

  console.log('Helius signature request: SUCCESS');
  console.log('Records returned:', signatures.length);
  console.log('Fields:', signatures.length
    ? Object.keys(signatures[0]).join(', ')
    : 'No signatures returned');

  console.log('This is a public RPC test address, not a candidate trading wallet.');
  console.log('Live transaction execution: DISABLED');
} catch (error) {
  console.log('History request failed:', error.message);
  process.exitCode = 1;
}
