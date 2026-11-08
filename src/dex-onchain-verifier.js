import { getProgramAccountInfo } from './helius-provider.js';
import { DEX_REGISTRY } from './dex-registry.js';

const BPF_LOADERS = new Set([
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoader2111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111'
]);

export async function verifyDexProgram(entry) {
  try {
    const result = await getProgramAccountInfo(entry.programId);
    const account = result?.value;

    if (!account) {
      return {
        name: entry.name,
        programId: entry.programId,
        status: 'NOT_FOUND',
        verified: false
      };
    }

    const executable = account.executable === true;
    const recognizedLoader = BPF_LOADERS.has(account.owner);

    return {
      name: entry.name,
      programId: entry.programId,
      accountExists: true,
      executable,
      owner: account.owner,
      recognizedLoader,
      verified: executable && recognizedLoader,
      status: executable && recognizedLoader
        ? 'ONCHAIN_VERIFIED'
        : 'REJECTED'
    };
  } catch (error) {
    return {
      name: entry.name,
      programId: entry.programId,
      status: 'RPC_ERROR',
      verified: false,
      error: error.message
    };
  }
}

export async function verifyDexRegistry() {
  const results = [];

  for (const entry of DEX_REGISTRY) {
    const result = await verifyDexProgram(entry);
    results.push(result);

    console.log(
      `${result.status}: ${result.name}`
    );
  }

  return {
    network: 'Solana Mainnet',
    checked: results.length,
    verified: results.filter(x => x.verified).length,
    rejected: results.filter(x => x.status === 'REJECTED').length,
    notFound: results.filter(x => x.status === 'NOT_FOUND').length,
    errors: results.filter(x => x.status === 'RPC_ERROR').length,
    results
  };
}
