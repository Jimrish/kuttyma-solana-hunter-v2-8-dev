
const PROFILE_URL = "https://api.dexscreener.com/token-profiles/latest/v1";
const BASE_URL = "https://api.dexscreener.com";
let cachedData = null;
let cachedAt = 0;
let pendingRequest = null;
const CACHE_MS = 45000;

function validAddress(value) {
  return typeof value === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function numeric(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function fetchJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw new Error(`DEX Screener HTTP ${response.status}`);
  }
  return response.json();
}

export async function getDexScreenerMarketData({
  fetchImpl = fetch,
  force = false
} = {}) {
  if (!force && cachedData && Date.now() - cachedAt < CACHE_MS) {
    return { ...cachedData, cached: true };
  }
  if (pendingRequest) return pendingRequest;

  pendingRequest = (async () => {
    const profiles = await fetchJson(fetchImpl, PROFILE_URL);
    if (!Array.isArray(profiles)) {
      throw new Error("Invalid DEX Screener profile response");
    }

    const addresses = [...new Set(
      profiles
        .filter(p => p.chainId === "solana")
        .map(p => p.tokenAddress)
        .filter(validAddress)
    )].slice(0, 60);

    const addressSet = new Set(addresses);
    const pairs = [];

    for (let i = 0; i < addresses.length; i += 30) {
      const batch = addresses.slice(i, i + 30);
      const result = await fetchJson(
        fetchImpl,
        `${BASE_URL}/tokens/v1/solana/${batch.join(",")}`
      );
      if (!Array.isArray(result)) {
        throw new Error("Invalid DEX Screener pair response");
      }

      for (const pair of result) {
        const token = pair.baseToken;
        if (
          pair.chainId !== "solana" ||
          !token ||
          !addressSet.has(token.address)
        ) continue;

        const tx = pair.txns || {};
        const volume = pair.volume || {};
        const change = pair.priceChange || {};

        pairs.push({
          tokenAddress: token.address,
          name: token.name || null,
          symbol: token.symbol || null,
          pairAddress: pair.pairAddress || null,
          dexId: pair.dexId || null,
          pairUrl: pair.url || null,
          quoteSymbol: pair.quoteToken?.symbol || null,
          priceUsd: numeric(pair.priceUsd),
          liquidityUsd: numeric(pair.liquidity?.usd),
          marketCapUsd: numeric(pair.marketCap),
          fdvUsd: numeric(pair.fdv),
          volumeUsd: {
            m5: numeric(volume.m5),
            h1: numeric(volume.h1),
            h6: numeric(volume.h6),
            h24: numeric(volume.h24)
          },
          priceChangePct: {
            m5: numeric(change.m5),
            h1: numeric(change.h1),
            h6: numeric(change.h6),
            h24: numeric(change.h24)
          },
          transactions: Object.fromEntries(
            ["m5", "h1", "h6", "h24"].map(period => [
              period,
              {
                buys: numeric(tx[period]?.buys),
                sells: numeric(tx[period]?.sells)
              }
            ])
          ),
          pairCreatedAt: numeric(pair.pairCreatedAt)
        });
      }
    }

    pairs.sort(
      (a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)
    );

    const data = {
      source: "DEXSCREENER",
      fetchedAt: new Date().toISOString(),
      discoveredTokenCount: addresses.length,
      pricedTokenCount: new Set(pairs.map(p => p.tokenAddress)).size,
      pairCount: pairs.length,
      pairs: pairs.slice(0, 120),
      cached: false
    };

    cachedData = data;
    cachedAt = Date.now();
    return data;
  })();

  try {
    return await pendingRequest;
  } finally {
    pendingRequest = null;
  }
}
