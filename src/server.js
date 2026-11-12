import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { db, getSystemState, getDatabaseSummary } from './db.js';
import { heliusProviderStatus, validateWalletAddress } from './helius-provider.js';
import { createWalletAnalysisHandler } from './wallet-analysis-api.js';
import { discoverSolanaCandidates } from './solana-market-discovery.js';
import { processHybridCandidates } from './hybrid-signal-engine.js';
import { ensurePaperExecutionTable } from './paper-trading-engine.js';
import { executeDelayedPaperEntry } from './paper-execution-simulator.js';
import { monitorPaperPositions } from './paper-position-monitor.js';
import { getDexScreenerMarketData } from './dexscreener-market-data.js';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');

function send(res, status, data, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

function overview() {
  const state = getSystemState();

  return {
    app: CONFIG.app,
    trading: {
      mode: state.tradingMode,
      liveTradingEnabled: state.liveTradingEnabled,
      transactionSigningEnabled: state.transactionSigningEnabled,
      paperRunning: state.paperRunning,
      balanceUsd: state.paperBalanceUsd,
      realizedPnlUsd: state.realizedPnlUsd,
      dailyRealizedPnlUsd: state.dailyRealizedPnlUsd
    },
    counts: {
      wallets: db.prepare('SELECT COUNT(*) AS n FROM wallets').get().n,
      qualifiedWallets: db.prepare(
        'SELECT COUNT(*) AS n FROM wallets WHERE qualified=1 AND verified_history=1'
      ).get().n,
      signals: db.prepare('SELECT COUNT(*) AS n FROM signals').get().n,
      openPositions: db.prepare(
        "SELECT COUNT(*) AS n FROM paper_positions WHERE status='OPEN'"
      ).get().n,
      closedPaperTrades: db.prepare('SELECT COUNT(*) AS n FROM paper_trades').get().n
    },
    strategyPerformance: {
      signals: db.prepare(`
        SELECT strategy, validation_status, COUNT(*) AS count
        FROM signals GROUP BY strategy, validation_status
        ORDER BY strategy, validation_status
      `).all(),
      openPositions: db.prepare(`
        SELECT strategy, COUNT(*) AS count
        FROM paper_positions WHERE status='OPEN'
        GROUP BY strategy ORDER BY strategy
      `).all(),
      closedTrades: db.prepare(`
        SELECT strategy, COUNT(*) AS count,
          ROUND(COALESCE(SUM(pnl_usd), 0), 8) AS netPnlUsd,
          SUM(CASE WHEN pnl_usd > 0 THEN 1 ELSE 0 END) AS winningTrades,
          ROUND(COALESCE(SUM(fees_usd), 0), 8) AS feesUsd
        FROM paper_trades GROUP BY strategy ORDER BY strategy
      `).all()
    },
    safety: {
      qualificationEnabled: false,
      historicalCoverageAudited: false,
      liveExecutionAvailable: false
    }
  };
}
const walletAnalysisHandler = createWalletAnalysisHandler({
  database: db,
  validateAddress: validateWalletAddress
});


const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${CONFIG.app.host}`);

      if (url.pathname === "/api/wallet-analysis") {
        return await walletAnalysisHandler(req, res);
      }

    if (req.method !== 'GET') {
      return send(res, 405, { error: 'Read-only API. Method not allowed.' });
    }

    if (url.pathname === '/api/health') {
      return send(res, 200, {
        status: 'OK',
        database: 'CONNECTED',
        helius: heliusProviderStatus(),
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === '/api/overview') {
      return send(res, 200, overview());
    }

    if (url.pathname === '/api/dexscreener') {
      const marketData = await getDexScreenerMarketData();
      return send(res, 200, marketData);
    }

    if (url.pathname === '/api/wallets') {
      const wallets = db.prepare(`
        SELECT address, source, discovered_at, last_checked_at,
               closed_trades, wins, losses, win_rate_pct,
               net_pnl_usd, profit_factor, max_drawdown_pct,
               verified_history, qualified, status
        FROM wallets ORDER BY last_checked_at DESC LIMIT 100
      `).all();

      return send(res, 200, { wallets });
    }

    if (url.pathname === '/api/signals') {
      const signals = db.prepare(`
        SELECT * FROM signals ORDER BY detected_at DESC LIMIT 100
      `).all();

      return send(res, 200, { signals });
    }

    if (url.pathname === '/api/paper') {
      const positions = db.prepare(`
        SELECT * FROM paper_positions ORDER BY opened_at DESC LIMIT 100
      `).all();

      const trades = db.prepare(`
        SELECT * FROM paper_trades ORDER BY closed_at DESC LIMIT 100
      `).all();

      return send(res, 200, { positions, trades });
    }

    if (url.pathname === '/api/database') {
      return send(res, 200, getDatabaseSummary());
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const file = path.join(publicDir, 'index.html');

      if (!fs.existsSync(file)) {
        return send(res, 503, { error: 'Dashboard page is not created yet.' });
      }

      return send(res, 200, fs.readFileSync(file, 'utf8'), 'text/html; charset=utf-8');
    }

    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    console.error('API error:', error.message);
    return send(res, 500, { error: 'Internal server error' });
  }
});


function startPaperTrading() {
  const state = getSystemState();

  if (state.tradingMode !== 'PAPER' ||
      state.liveTradingEnabled !== false ||
      state.transactionSigningEnabled !== false) {
    console.error('[PAPER] Safety check failed. Trading services not started.');
    return;
  }

  ensurePaperExecutionTable(db);

  let discoveryBusy = false;
  let monitorBusy = false;

  async function runPositionMonitor() {
    if (monitorBusy) return;
    monitorBusy = true;

    try {
      const current = getSystemState();

      if (current.tradingMode !== 'PAPER' ||
          current.liveTradingEnabled !== false ||
          current.transactionSigningEnabled !== false) {
        console.error('[PAPER MONITOR] Safety check failed.');
        return;
      }

      const monitor = await monitorPaperPositions({
        database: db,
        config: CONFIG
      });

      console.log(
        `[PAPER MONITOR] checked=${monitor.checked} ` +
        `updated=${monitor.updated} closed=${monitor.closed} ` +
        `missingPrices=${monitor.missingPrices.length} ` +
        `errors=${monitor.errors.length}`
      );

      for (const error of monitor.errors) {
        console.warn('[PAPER MONITOR DETAIL]', error);
      }
    } catch (error) {
      console.error('[PAPER MONITOR]', error.message);
    } finally {
      monitorBusy = false;
    }
  }

  async function runDiscoveryCycle() {
    if (discoveryBusy) return;

    const current = getSystemState();

    // Never enable paper trading automatically on startup.
    if (current.paperRunning !== true) return;

    if (current.tradingMode !== 'PAPER' ||
        current.liveTradingEnabled !== false ||
        current.transactionSigningEnabled !== false) {
      console.error('[PAPER DISCOVERY] Safety check failed.');
      return;
    }

    discoveryBusy = true;

    try {
      const now = new Date();
      const discovery = await discoverSolanaCandidates({ limit: 60 });

      const results = processHybridCandidates({
        database: db,
        candidates: discovery.candidates,
        now
      });

      const byToken = new Map(
        discovery.candidates.map(c => [c.tokenAddress, c])
      );

      let opened = 0;

      const prioritizedResults = [...results].sort((a, b) => {
        const priority = { SMART_MONEY: 0, MOMENTUM: 1 };
        return (priority[a.strategy] ?? 2) - (priority[b.strategy] ?? 2);
      });

      for (const result of prioritizedResults) {
        const approved =
          (result.strategy === 'SMART_MONEY' && result.status === 'PAPER_APPROVED') ||
          (result.strategy === 'MOMENTUM' && result.status === 'MOMENTUM_APPROVED');
        if (!approved) continue;

        // Recheck the pause flag before every entry.
        if (getSystemState().paperRunning !== true) break;

        const candidate = byToken.get(result.tokenAddress);
        if (!candidate) continue;

        const alreadyOpen = db.prepare(
          "SELECT 1 FROM paper_positions WHERE token_address = ? AND status = 'OPEN'"
        ).get(result.tokenAddress);

        if (alreadyOpen) continue;

        try {
          const execution = await executeDelayedPaperEntry({
            database: db,
            signalId: result.signalId,
            tokenAddress: result.tokenAddress,
            symbol: candidate.symbol,
            marketPrice: Number(candidate.priceUsd),
            config: CONFIG
          });

          opened++;
          console.log(
            '[PAPER ENTRY]',
            result.tokenAddress,
            `delay=${execution.delayMs}ms`,
            `quoteAge=${execution.quoteAgeMs}ms`,
            `entry=${execution.entryPrice}`
          );
        } catch (error) {
          console.warn('[PAPER ENTRY]', result.tokenAddress, error.message);
        }
      }

      console.log(
        `[PAPER] Discovered ${discovery.discoveredTokenCount}; ` +
        `priced ${discovery.pricedTokenCount}; opened ${opened}`
      );
    } catch (error) {
      console.error('[PAPER DISCOVERY]', error.message);
    } finally {
      discoveryBusy = false;
    }
  }

  console.log('[PAPER] Independent monitoring and discovery schedulers started.');
  console.log(
    `[PAPER] New entries: ${getSystemState().paperRunning ? 'ENABLED' : 'PAUSED'}`
  );

  // Existing positions are monitored even when new entries are paused.
  void runPositionMonitor();
  setInterval(() => void runPositionMonitor(), 15000);

  // Discovery and entries are independently controlled by paperRunning.
  void runDiscoveryCycle();
  setInterval(() => void runDiscoveryCycle(), 60000);
}

server.listen(CONFIG.app.port, CONFIG.app.host, () => {
  console.log(`${CONFIG.app.name} v${CONFIG.app.version}`);
  console.log(`Read-only API: http://${CONFIG.app.host}:${CONFIG.app.port}`);
  console.log('Trading mode: PAPER');
  console.log('Live execution: DISABLED');
  startPaperTrading();
});
