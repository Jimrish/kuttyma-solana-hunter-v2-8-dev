const DEFAULT_RULES = Object.freeze({
  minLiquidityUsd: 10000,
  minVolume24hUsd: 10000,
  minTransactions24h: 100,
  minPoolAgeMinutes: 10,
  maxPoolAgeDays: 30,
  minPriceChange24hPct: 0,
  minVerifiedWallets: 1,
  smartMoneyLookbackHours: 24,
  minimumClosedTrades: 100,
  minimumWinRatePct: 0,
});

function validSolanaAddress(value) {
  return typeof value === 'string' &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function numeric(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function evaluateMarketCandidate(candidate, rules = DEFAULT_RULES, nowMs = Date.now()) {
  const price = numeric(candidate.priceUsd);
  const liquidity = numeric(candidate.liquidityUsd);
  const volume = numeric(candidate.volume24hUsd);
  const buys = numeric(candidate.buys24h);
  const sells = numeric(candidate.sells24h);
  const change = numeric(candidate.priceChange24hPct);
  const created = numeric(candidate.pairCreatedAt);
  const reject = reason => ({ approved: false, reason });

  if (!validSolanaAddress(candidate.tokenAddress)) return reject('INVALID_TOKEN_ADDRESS');
  if (!candidate.pairAddress) return reject('MISSING_POOL_ADDRESS');
  if (price === null || price <= 0) return reject('INVALID_PRICE');
  if (liquidity === null || liquidity < rules.minLiquidityUsd) return reject('INSUFFICIENT_LIQUIDITY');
  if (volume === null || volume < rules.minVolume24hUsd) return reject('INSUFFICIENT_24H_VOLUME');
  if (buys === null || sells === null || buys < 0 || sells < 0) return reject('MISSING_TRANSACTION_ACTIVITY');
  if (buys + sells < rules.minTransactions24h) return reject('INSUFFICIENT_TRANSACTION_ACTIVITY');
  if (change === null || change < rules.minPriceChange24hPct) return reject('MOMENTUM_FILTER_FAILED');
  if (created === null || created <= 0) return reject('MISSING_POOL_CREATION_TIME');

  const ageMinutes = (nowMs - created) / 60000;
  if (ageMinutes < rules.minPoolAgeMinutes) return reject('POOL_TOO_NEW');
  if (ageMinutes > rules.maxPoolAgeDays * 1440) return reject('POOL_TOO_OLD');

  const liquidityScore = Math.min(100, liquidity / rules.minLiquidityUsd * 100);
  const volumeScore = Math.min(100, volume / rules.minVolume24hUsd * 100);
  const activityScore = Math.min(100, (buys + sells) / rules.minTransactions24h * 100);
  const momentumScore = Math.min(100, Math.max(0, change) * 2);
  const score = liquidityScore * 0.30 + volumeScore * 0.30 +
    activityScore * 0.20 + momentumScore * 0.20;

  return {
    approved: true,
    score: Math.round(score * 100) / 100,
    ageMinutes: Math.round(ageMinutes),
    metrics: { price, liquidity, volume, buys, sells, change },
  };
}

function findVerifiedSmartMoneyEvidence(database, tokenAddress, now, rules) {
  const since = new Date(
    now.getTime() - rules.smartMoneyLookbackHours * 3600000
  ).toISOString();

  const rows = database.prepare(`
    SELECT w.address AS wallet_address, w.closed_trades, w.win_rate_pct,
      wt.id AS trade_id, wt.entry_price, wt.quantity, wt.opened_at
    FROM wallet_trades wt
    INNER JOIN wallets w ON w.address = wt.wallet_address
    WHERE wt.token_address = ?
      AND UPPER(wt.side) = 'BUY'
      AND wt.verified = 1
      AND wt.entry_price > 0
      AND wt.quantity > 0
      AND wt.opened_at >= ?
      AND w.qualified = 1
      AND w.verified_history = 1
      AND w.closed_trades >= ?
      AND COALESCE(w.win_rate_pct, 0) >= ?
  `).all(tokenAddress, since, rules.minimumClosedTrades, rules.minimumWinRatePct);

  const wallets = [...new Set(rows.map(row => row.wallet_address))];
  const qualified = wallets.length >= rules.minVerifiedWallets;

  return {
    qualified,
    verifiedWalletCount: wallets.length,
    walletAddresses: wallets,
    evidenceCount: rows.length,
    reason: qualified
      ? 'VERIFIED_SMART_MONEY_EVIDENCE_FOUND'
      : 'WAITING_FOR_VERIFIED_WALLET',
  };
}

export function processHybridCandidates({
  database,
  candidates,
  now = new Date(),
  rules: overrides = {},
}) {
  if (!database || typeof database.prepare !== 'function') {
    throw new Error('A valid database connection is required');
  }
  if (!Array.isArray(candidates)) throw new Error('candidates must be an array');

  const rules = { ...DEFAULT_RULES, ...overrides };
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Invalid evaluation time');

  const insert = database.prepare(`
    INSERT INTO signals (
      token_address, symbol, source, detected_at, entry_reference_price,
      rank_score, experimental_score, sustained_momentum_score,
      score_coverage, liquidity_usd, pool_address, validation_status, strategy
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const findDuplicate = database.prepare(`
    SELECT id FROM signals
    WHERE token_address = ? AND strategy = ? AND detected_at >= ?
      AND validation_status IN (
        'PENDING', 'WAITING_FOR_VERIFIED_WALLET',
        'PAPER_APPROVED', 'MOMENTUM_APPROVED', 'REJECTED_MARKET_FILTER'
      )
    LIMIT 1
  `);

  const duplicateSince = new Date(nowDate.getTime() - 30 * 60000).toISOString();
  const results = [];

  const run = database.transaction(() => {
    for (const candidate of candidates) {
      const tokenAddress = candidate?.tokenAddress;

      if (!validSolanaAddress(tokenAddress)) {
        results.push({
          tokenAddress: tokenAddress || null,
          strategy: null,
          status: 'REJECTED',
          reason: 'INVALID_TOKEN_ADDRESS',
        });
        continue;
      }

      const market = evaluateMarketCandidate(candidate, rules, nowDate.getTime());
      const smartMoney = market.approved
        ? findVerifiedSmartMoneyEvidence(database, tokenAddress, nowDate, rules)
        : {
            qualified: false,
            verifiedWalletCount: 0,
            walletAddresses: [],
            evidenceCount: 0,
            reason: 'MARKET_FILTER_FAILED',
          };

      // Smart Money first: it receives priority if both strategies qualify.
      const strategies = [
        {
          strategy: 'SMART_MONEY',
          status: !market.approved
            ? 'REJECTED_MARKET_FILTER'
            : smartMoney.qualified
              ? 'PAPER_APPROVED'
              : 'WAITING_FOR_VERIFIED_WALLET',
        },
        {
          strategy: 'MOMENTUM',
          status: market.approved
            ? 'MOMENTUM_APPROVED'
            : 'REJECTED_MARKET_FILTER',
        },
      ];

      for (const item of strategies) {
        if (findDuplicate.get(tokenAddress, item.strategy, duplicateSince)) {
          results.push({
            tokenAddress,
            strategy: item.strategy,
            status: 'DUPLICATE',
            reason: 'RECENT_SIGNAL_ALREADY_EXISTS',
            market,
            smartMoney,
          });
          continue;
        }

        const result = insert.run(
          tokenAddress,
          candidate.symbol || null,
          'DEXSCREENER_MOMENTUM',
          nowDate.toISOString(),
          numeric(candidate.priceUsd) || 0,
          market.score ?? null,
          numeric(candidate.experimentalScore),
          numeric(candidate.sustainedMomentumScore),
          market.approved ? 1 : 0,
          numeric(candidate.liquidityUsd),
          candidate.pairAddress || null,
          item.status,
          item.strategy
        );

        results.push({
          tokenAddress,
          strategy: item.strategy,
          signalId: Number(result.lastInsertRowid),
          status: item.status,
          market,
          smartMoney,
        });
      }
    }
  });

  run();
  return results;
}

export { evaluateMarketCandidate, findVerifiedSmartMoneyEvidence };
