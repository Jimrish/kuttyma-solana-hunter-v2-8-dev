import { getSolanaTokenPrices } from './paper-price-provider.js';

const PROFILE_URL =
  'https://api.dexscreener.com/token-profiles/latest/v1';

function validAddress(value) {
  return typeof value === 'string' &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

export async function discoverSolanaCandidates({
  fetchImpl = fetch,
  priceProvider = getSolanaTokenPrices,
  limit = 60,
  timeoutMs = 10000
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 300) {
    throw new Error('limit must be between 1 and 300');
  }

  const response = await fetchImpl(PROFILE_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    throw new Error(`DEX Screener profile HTTP ${response.status}`);
  }

  const profiles = await response.json();

  if (!Array.isArray(profiles)) {
    throw new Error('Invalid DEX Screener profile response');
  }

  const addresses = [
    ...new Set(
      profiles
        .filter(profile => profile.chainId === 'solana')
        .map(profile => profile.tokenAddress)
        .filter(validAddress)
    )
  ].slice(0, limit);

  const candidates = [];

  for (let i = 0; i < addresses.length; i += 30) {
    const batch = addresses.slice(i, i + 30);

    const result = await priceProvider(batch, {
      fetchImpl,
      minLiquidityUsd: 0,
      timeoutMs
    });

    for (const address of batch) {
      const candidate = result.prices?.[address];

      if (candidate) {
        candidates.push(candidate);
      }
    }
  }

  return {
    source: 'DEXSCREENER_LATEST_TOKEN_PROFILES',
    fetchedAt: new Date().toISOString(),
    discoveredTokenCount: addresses.length,
    pricedTokenCount: candidates.length,
    skippedTokenCount: addresses.length - candidates.length,
    candidates
  };
}
