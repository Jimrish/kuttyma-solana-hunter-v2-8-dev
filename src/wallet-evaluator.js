import { db } from './db.js';
import { CONFIG } from './config.js';

const round = (n, digits = 2) =>
  Number(n.toFixed(digits));

function calculateProfitFactor(trades) {
  const profits = trades
    .filter(t => t.pnlUsd > 0)
    .reduce((s, t) => s + t.pnlUsd, 0);

  const losses = Math.abs(trades
    .filter(t => t.pnlUsd < 0)
    .reduce((s, t) => s + t.pnlUsd, 0));

  if (losses === 0) return profits > 0 ? null : 0;
  return round(profits / losses, 3);
}

function calculateDrawdown(trades) {
  let equity = 0;
  let peak = 0;
  let maximum = 0;

  for (const trade of [...trades].sort(
    (a, b) => new Date(a.closedAt) - new Date(b.closedAt)
  )) {
    equity += trade.pnlUsd;
    peak = Math.max(peak, equity);

    if (peak > 0) {
      maximum = Math.max(maximum, (peak - equity) / peak * 100);
    }
  }

  return round(maximum);
}

export function evaluateWallet(candidate) {
  const address = String(candidate?.address || '').trim();

  if (!address) {
    return { qualified: false, reason: 'Missing wallet address' };
  }

  const trades = Array.isArray(candidate.closedTrades)
    ? candidate.closedTrades
    : [];

  // Fail closed until an independent history auditor is implemented.
  // Never trust candidate.historyVerified supplied by a caller.
  const verified = false;

  const minimum = CONFIG.wallets.minimumClosedTrades;

  if (!verified) {
    return {
      address,
      qualified: false,
      reason: 'History coverage audit is not yet available',
      historyVerified: false,
      closedTrades: trades.length
    };
  }

  if (trades.length < minimum) {
    return {
      address,
      qualified: false,
      reason: `Requires at least ${minimum} verified closed trades`,
      historyVerified: false,
      closedTrades: trades.length
    };
  }

  const wins = trades.filter(t => Number(t.pnlUsd) > 0).length;
  const losses = trades.filter(t => Number(t.pnlUsd) < 0).length;
  const netPnl = trades.reduce((s, t) => s + Number(t.pnlUsd), 0);
  const winRate = wins / trades.length * 100;
  const profitFactor = calculateProfitFactor(
    trades.map(t => ({ ...t, pnlUsd: Number(t.pnlUsd) }))
  );
  const drawdown = calculateDrawdown(
    trades.map(t => ({ ...t, pnlUsd: Number(t.pnlUsd) }))
  );

  const metrics = {
    closedTrades: trades.length,
    wins,
    losses,
    winRatePct: round(winRate),
    netPnlUsd: round(netPnl),
    profitFactor,
    maxDrawdownPct: drawdown
  };

  const score =
    Math.min(winRate, 100) * 0.30 +
    Math.min(profitFactor ?? 0, 5) / 5 * 100 * 0.30 +
    Math.max(0, 100 - Math.min(drawdown, 100)) * 0.20 +
    Math.min(trades.length / 500, 1) * 100 * 0.20;

  return {
    address,
    qualified: netPnl > 0,
    reason: netPnl > 0 ? 'Verified profitable history' : 'Non-positive net P&L',
    historyVerified: false,
    ...metrics,
    rankingScore: round(score)
  };
}

export function rankWallets(candidates) {
  const limit = CONFIG.wallets.evaluationLimit;

  const evaluated = candidates
    .slice(0, limit)
    .map(evaluateWallet);

  const qualified = evaluated
    .filter(w => w.qualified)
    .sort((a, b) => b.rankingScore - a.rankingScore);

  const rejected = evaluated.filter(w => !w.qualified);

  return {
    evaluated: evaluated.length,
    qualified: qualified.length,
    rejected: rejected.length,
    wallets: qualified,
    rejectedWallets: rejected
  };
}

export function saveWalletEvaluation(result, source = 'unknown') {
  if (!result.address) {
    throw new Error('Wallet address is required');
  }

  const now = new Date().toISOString();

  const save = db.transaction(() => {
    db.prepare(`
      INSERT INTO wallets (
        address, source, discovered_at, last_checked_at,
        closed_trades, wins, losses, win_rate_pct,
        net_pnl_usd, profit_factor, max_drawdown_pct,
        verified_history, qualified, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET
        source = excluded.source,
        last_checked_at = excluded.last_checked_at,
        closed_trades = excluded.closed_trades,
        wins = excluded.wins,
        losses = excluded.losses,
        win_rate_pct = excluded.win_rate_pct,
        net_pnl_usd = excluded.net_pnl_usd,
        profit_factor = excluded.profit_factor,
        max_drawdown_pct = excluded.max_drawdown_pct,
        verified_history = excluded.verified_history,
        qualified = excluded.qualified,
        status = excluded.status
    `).run(
      result.address,
      source,
      now,
      now,
      result.closedTrades || 0,
      result.wins || 0,
      result.losses || 0,
      result.winRatePct ?? null,
      result.netPnlUsd ?? null,
      result.profitFactor ?? null,
      result.maxDrawdownPct ?? null,
      result.historyVerified ? 1 : 0,
      result.qualified ? 1 : 0,
      result.qualified ? 'QUALIFIED' : 'REJECTED'
    );

    db.prepare(`
      INSERT INTO wallet_evaluations (
        wallet_address, evaluated_at, closed_trades,
        win_rate_pct, net_pnl_usd, profit_factor,
        max_drawdown_pct, verified, qualified, rejection_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      result.address,
      now,
      result.closedTrades || 0,
      result.winRatePct ?? null,
      result.netPnlUsd ?? null,
      result.profitFactor ?? null,
      result.maxDrawdownPct ?? null,
      result.historyVerified ? 1 : 0,
      result.qualified ? 1 : 0,
      result.qualified ? null : result.reason
    );
  });

  save();
}

export function getQualifiedWallets() {
  return db.prepare(`
    SELECT * FROM wallets
    WHERE qualified = 1 AND verified_history = 1
    ORDER BY win_rate_pct DESC, profit_factor DESC
    LIMIT ?
  `).all(CONFIG.wallets.evaluationLimit);
}
