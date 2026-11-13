const WINDOW_1M = 60_000;
const WINDOW_3M = 180_000;

function sumEvents(events, since) {
  return events
    .filter(event => event.ts >= since)
    .reduce((sum, event) => sum + event.delta, 0);
}

function countEvents(events, since) {
  return events.filter(
    event => event.ts >= since && event.delta !== 0
  ).length;
}

function stabilityScore(events, since) {
  const reserves = events
    .filter(event => event.ts >= since)
    .map(event => event.reserve)
    .filter(value => Number.isFinite(value) && value > 0);

  if (reserves.length < 2) return null;

  const average = reserves.reduce((a, b) => a + b, 0) / reserves.length;
  const range = Math.max(...reserves) - Math.min(...reserves);
  const variationPct = (range / average) * 100;

  return {
    variationPct: Number(variationPct.toFixed(2)),
    score: Math.max(0, Math.min(100, 100 - variationPct * 5))
  };
}

export function scorePoolMomentum({
  pool,
  baseState,
  quoteState,
  now = Date.now()
}) {
  if (!pool || !baseState || !quoteState) return null;

  const baseEvents = baseState.history || [];
  const quoteEvents = quoteState.history || [];

  const oneMinuteAgo = now - WINDOW_1M;
  const threeMinutesAgo = now - WINDOW_3M;

  const quoteNet1m = sumEvents(quoteEvents, oneMinuteAgo);
  const quoteNet3m = sumEvents(quoteEvents, threeMinutesAgo);
  const baseNet1m = sumEvents(baseEvents, oneMinuteAgo);
  const baseNet3m = sumEvents(baseEvents, threeMinutesAgo);

  const quoteUpdates1m = countEvents(quoteEvents, oneMinuteAgo);
  const quoteUpdates3m = countEvents(quoteEvents, threeMinutesAgo);
  const baseUpdates3m = countEvents(baseEvents, threeMinutesAgo);

  const quoteReserve = quoteEvents.length
    ? quoteEvents[quoteEvents.length - 1].reserve
    : null;

  const baseReserve = baseEvents.length
    ? baseEvents[baseEvents.length - 1].reserve
    : null;

  const liquidityStability = stabilityScore(quoteEvents, threeMinutesAgo);
  const ageMinutes = Math.max(0, (now - pool.createdAt) / 60000);

  const quoteFlowPct = quoteReserve > 0
    ? (quoteNet3m / quoteReserve) * 100
    : 0;

  const baseReductionPct = baseReserve > 0
    ? (-baseNet3m / baseReserve) * 100
    : 0;

  const flowScore = Math.max(0, Math.min(100, quoteFlowPct * 10));
  const baseScore = Math.max(0, Math.min(100, baseReductionPct * 10));
  const activityScore = Math.min(100, quoteUpdates3m * 10 + baseUpdates3m * 5);
  const stabilityScoreValue = liquidityStability?.score ?? 0;

  const ageScore = ageMinutes <= 1
    ? 40
    : ageMinutes <= 5
      ? 100
      : ageMinutes <= 10
        ? 75
        : ageMinutes <= 20
          ? 40
          : 10;

  const score = Math.round(
    flowScore * 0.35 +
    baseScore * 0.25 +
    activityScore * 0.20 +
    stabilityScoreValue * 0.10 +
    ageScore * 0.10
  );

  const sufficientData = quoteUpdates3m >= 2 && baseUpdates3m >= 2;

  return {
    pool: pool.pool,
    tokenAddress: pool.baseMint,
    quoteMint: pool.quoteMint,
    ageMinutes: Number(ageMinutes.toFixed(2)),
    score,
    confidence: sufficientData ? 'BUILDING' : 'LOW_DATA',
    metrics: {
      quoteNet1m: Number(quoteNet1m.toFixed(6)),
      quoteNet3m: Number(quoteNet3m.toFixed(6)),
      baseNet1m: Number(baseNet1m.toFixed(6)),
      baseNet3m: Number(baseNet3m.toFixed(6)),
      quoteUpdates1m,
      quoteUpdates3m,
      baseUpdates3m,
      quoteFlowPct: Number(quoteFlowPct.toFixed(3)),
      baseReductionPct: Number(baseReductionPct.toFixed(3)),
      liquidityVariationPct: liquidityStability?.variationPct ?? null
    }
  };
}

export function rankPoolMomentum(candidates) {
  return candidates
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
}
