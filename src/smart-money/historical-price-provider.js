const BASE_URL = 'https://coins.llama.fi/prices/historical';

const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const COIN_KEY = `solana:${WSOL_MINT}`;

export async function getHistoricalSolUsd(
  timestamp,
  {
    fetchImpl = fetch,
    minConfidence = 0.95,
    maxDifferenceSeconds = 60,
    timeoutMs = 10000
  } = {}
) {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error('Valid Unix timestamp in seconds required');
  }

  if (
    !Number.isFinite(minConfidence) ||
    minConfidence < 0 ||
    minConfidence > 1
  ) {
    throw new Error('Invalid minimum confidence');
  }

  if (
    !Number.isSafeInteger(maxDifferenceSeconds) ||
    maxDifferenceSeconds < 0
  ) {
    throw new Error('Invalid maximum timestamp difference');
  }

  const url = `${BASE_URL}/${timestamp}/${COIN_KEY}`;

  let response;

  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    return {
      status: 'UNAVAILABLE',
      reason: `Historical price request failed: ${error.message}`,
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp
    };
  }

  if (!response.ok) {
    return {
      status: 'UNAVAILABLE',
      reason: `Historical price HTTP ${response.status}`,
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp
    };
  }

  let data;

  try {
    data = await response.json();
  } catch {
    return {
      status: 'UNAVAILABLE',
      reason: 'Invalid historical price response JSON',
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp
    };
  }

  const item = data?.coins?.[COIN_KEY];

  if (!item) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Historical SOL/USD price unavailable',
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp
    };
  }

  const price = Number(item.price);
  const priceTimestamp = Number(item.timestamp);
  const confidence = Number(item.confidence);

  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isSafeInteger(priceTimestamp) ||
    !Number.isFinite(confidence)
  ) {
    return {
      status: 'REJECTED',
      reason: 'Invalid price, timestamp or confidence evidence',
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp
    };
  }

  const differenceSeconds = Math.abs(priceTimestamp - timestamp);

  if (confidence < minConfidence) {
    return {
      status: 'REJECTED',
      reason: 'Historical price confidence below threshold',
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp,
      priceTimestamp,
      confidence,
      differenceSeconds
    };
  }

  if (differenceSeconds > maxDifferenceSeconds) {
    return {
      status: 'REJECTED',
      reason: 'Historical price timestamp outside permitted window',
      source: 'DEFILLAMA',
      requestedTimestamp: timestamp,
      priceTimestamp,
      confidence,
      differenceSeconds
    };
  }

  return {
    status: 'VERIFIED',
    asset: 'WSOL',
    quoteCurrency: 'USD',
    priceUsd: String(item.price),
    source: 'DEFILLAMA',
    requestedTimestamp: timestamp,
    priceTimestamp,
    differenceSeconds,
    confidence,
    policy: {
      minConfidence,
      maxDifferenceSeconds
    }
  };
}
