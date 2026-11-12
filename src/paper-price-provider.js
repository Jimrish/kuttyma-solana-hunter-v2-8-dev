const BASE_URL = 'https://api.dexscreener.com';

export async function getSolanaTokenPrices(
  tokenAddresses,
  {
    fetchImpl = fetch,
    minLiquidityUsd = 0,
    timeoutMs = 10000,
    requiredPoolAddresses = {}
  } = {}
) {
  if (!Array.isArray(tokenAddresses) ||
      tokenAddresses.length === 0 ||
      tokenAddresses.length > 30) {
    throw new Error('Provide between 1 and 30 token addresses');
  }

  const addresses = [...new Set(tokenAddresses)];

  if (addresses.some(address =>
    typeof address !== 'string' ||
    address.length < 32 ||
    address.length > 44
  )) {
    throw new Error('Invalid token address');
  }

  const url =
    `${BASE_URL}/tokens/v1/solana/${addresses.join(',')}`;

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    throw new Error(`DEX Screener HTTP ${response.status}`);
  }

  const pairs = await response.json();

  if (!Array.isArray(pairs)) {
    throw new Error('Invalid DEX Screener response');
  }

  const best = new Map();

  for (const pair of pairs) {
    if (pair.chainId !== 'solana') continue;

    const address = pair.baseToken?.address;
    const price = Number(pair.priceUsd);
    const liquidity = Number(pair.liquidity?.usd || 0);

    if (
      !addresses.includes(address) ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(liquidity) ||
      liquidity < minLiquidityUsd
    ) continue;

    const requiredPool = requiredPoolAddresses[address];

    if (requiredPool && pair.pairAddress !== requiredPool) {
      continue;
    }

    const existing = best.get(address);

    if (!existing || liquidity > existing.liquidityUsd) {
      best.set(address, {
        tokenAddress: address,
        symbol: pair.baseToken.symbol || null,
        priceUsd: price,
        liquidityUsd: liquidity,
        volume24hUsd: Number(pair.volume?.h24 || 0),
        buys24h: Number(pair.txns?.h24?.buys || 0),
        sells24h: Number(pair.txns?.h24?.sells || 0),
        priceChange24hPct: Number(pair.priceChange?.h24 || 0),
        pairCreatedAt: Number(pair.pairCreatedAt || 0),
        pairAddress: pair.pairAddress || null,
        source: 'DEXSCREENER'
      });
    }
  }

  return {
    fetchedAt: new Date().toISOString(),
    prices: Object.fromEntries(best)
  };
}
