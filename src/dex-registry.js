import { PublicKey } from '@solana/web3.js';

export const DEX_REGISTRY = Object.freeze([
  {
    name: 'Jupiter Swap V6',
    programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
    role: 'ROUTER',
    source: 'https://developers.jup.ag/docs/api-reference/swap/program-id-to-label.md'
  },
  {
    name: 'Raydium AMM V4',
    programId: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
    role: 'DEX',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Raydium CPMM',
    programId: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
    role: 'DEX',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Raydium CLMM',
    programId: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
    role: 'DEX',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Orca Whirlpool',
    programId: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
    role: 'DEX',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Meteora DLMM',
    programId: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
    role: 'DEX',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Meteora DBC',
    programId: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',
    role: 'BONDING_CURVE',
    source: 'https://docs.vybenetwork.com/docs/supported-protocols'
  },
  {
    name: 'Pump.fun Bonding Curve',
    programId: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
    role: 'BONDING_CURVE',
    source: 'https://github.com/pump-fun/pump-public-docs'
  },
  {
    name: 'PumpSwap AMM',
    programId: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
    role: 'DEX',
    source: 'https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_SWAP_README.md'
  }
].map(entry => Object.freeze({
  ...entry,
  verificationStatus: 'PENDING_ONCHAIN_CHECK'
})));

export function validateRegistryAddresses() {
  return DEX_REGISTRY.map(entry => {
    try {
      const key = new PublicKey(entry.programId);

      return {
        name: entry.name,
        programId: entry.programId,
        validAddress: key.toBase58() === entry.programId,
        verificationStatus: entry.verificationStatus
      };
    } catch {
      return {
        name: entry.name,
        programId: entry.programId,
        validAddress: false,
        verificationStatus: entry.verificationStatus
      };
    }
  });
}

// Only addresses explicitly verified on-chain can enter the active allowlist.
export function getVerifiedDexProgramIds() {
  return DEX_REGISTRY
    .filter(entry => entry.verificationStatus === 'ONCHAIN_VERIFIED')
    .map(entry => entry.programId);
}
