import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { db, getSystemState, getDatabaseSummary } from './db.js';
import { heliusProviderStatus, validateWalletAddress } from './helius-provider.js';
import { createWalletAnalysisHandler } from './wallet-analysis-api.js';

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

server.listen(CONFIG.app.port, CONFIG.app.host, () => {
  console.log(`${CONFIG.app.name} v${CONFIG.app.version}`);
  console.log(`Read-only API: http://${CONFIG.app.host}:${CONFIG.app.port}`);
  console.log('Trading mode: PAPER');
  console.log('Live execution: DISABLED');
});
