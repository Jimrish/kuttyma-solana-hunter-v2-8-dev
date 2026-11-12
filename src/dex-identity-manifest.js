import { DEX_REGISTRY } from './dex-registry.js';

export const DEX_IDENTITY_MANIFEST = Object.freeze([
  {
    name: 'Jupiter Swap V6',
    programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
    role: 'ROUTER',
    officialSources: [
      'https://developers.jup.ag/docs/swap/v1/common-errors',
      'https://github.com/jup-ag/instruction-parser'
    ],
    sourceEvidence: 'OFFICIAL_DOCUMENTATION_AND_PARSER',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Raydium AMM V4',
    programId: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
    role: 'DEX',
    officialSources: [
      'https://github.com/raydium-io/raydium-docs-v1/blob/main/reference/program-addresses.mdx',
      'https://github.com/raydium-io/raydium-amm'
    ],
    sourceEvidence: 'OFFICIAL_ADDRESS_REFERENCE_AND_SOURCE',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Raydium CPMM',
    programId: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
    role: 'DEX',
    officialSources: [
      'https://github.com/raydium-io/raydium-docs-v1/blob/main/reference/program-addresses.mdx',
      'https://github.com/raydium-io/raydium-cp-swap'
    ],
    sourceEvidence: 'OFFICIAL_ADDRESS_REFERENCE_AND_SOURCE',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Raydium CLMM',
    programId: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
    role: 'DEX',
    officialSources: [
      'https://github.com/raydium-io/raydium-docs-v1/blob/main/reference/program-addresses.mdx',
      'https://github.com/raydium-io/raydium-clmm'
    ],
    sourceEvidence: 'OFFICIAL_ADDRESS_REFERENCE_AND_SOURCE',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Orca Whirlpool',
    programId: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
    role: 'DEX',
    officialSources: [
      'https://github.com/orca-so/whirlpools',
      'https://github.com/orca-so/whirlpools/blob/main/programs/whirlpool/src/lib.rs'
    ],
    sourceEvidence: 'OFFICIAL_REPOSITORY_AND_DECLARED_PROGRAM_ID',
    buildEvidence: 'VERIFIABLE_BUILD_CLAIM_NOT_REPRODUCED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Meteora DLMM',
    programId: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
    role: 'DEX',
    officialSources: [
      'https://github.com/MeteoraAg/docs/blob/main/developer-guides/dlmm/index.mdx'
    ],
    sourceEvidence: 'OFFICIAL_DOCUMENTATION_AND_IDL_REFERENCE',
    buildEvidence: 'PUBLIC_SOURCE_NOT_AVAILABLE_BUILD_UNVERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Meteora DBC',
    programId: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',
    role: 'BONDING_CURVE',
    officialSources: [
      'https://github.com/MeteoraAg/docs/blob/main/developer-guides/dbc/index.mdx',
      'https://github.com/MeteoraAg/dynamic-bonding-curve'
    ],
    sourceEvidence: 'OFFICIAL_DOCUMENTATION_AND_SOURCE_REPOSITORY',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'Pump.fun Bonding Curve',
    programId: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
    role: 'BONDING_CURVE',
    officialSources: [
      'https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md'
    ],
    sourceEvidence: 'OFFICIAL_PROTOCOL_DOCUMENTATION',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  },
  {
    name: 'PumpSwap AMM',
    programId: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
    role: 'DEX',
    officialSources: [
      'https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_SWAP_README.md'
    ],
    sourceEvidence: 'OFFICIAL_PROTOCOL_DOCUMENTATION',
    buildEvidence: 'NOT_INDEPENDENTLY_VERIFIED',
    identityStatus: 'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  }
].map(item => Object.freeze({
  ...item,
  officialSources: Object.freeze(item.officialSources)
})));

export function validateDexIdentityManifest() {
  const registry = new Map(
    DEX_REGISTRY.map(item => [item.programId, item])
  );

  const seen = new Set();

  return DEX_IDENTITY_MANIFEST.map(item => {
    const registryEntry = registry.get(item.programId);

    const valid = Boolean(
      registryEntry &&
      registryEntry.name === item.name &&
      registryEntry.role === item.role &&
      item.officialSources.length > 0 &&
      item.officialSources.every(url => url.startsWith('https://')) &&
      item.identityStatus === 'DOCUMENTED_PENDING_FINAL_VERIFICATION' &&
      !seen.has(item.programId)
    );

    seen.add(item.programId);

    return {
      name: item.name,
      programId: item.programId,
      valid,
      identityStatus: item.identityStatus,
      buildEvidence: item.buildEvidence
    };
  });
}
