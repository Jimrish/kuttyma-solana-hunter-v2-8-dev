import { runWalletAnalysis } from './wallet-analysis-runner.js';

const MAX_BODY_BYTES = 1024;
const MAX_TRANSACTIONS = 50;

export function createWalletAnalysisHandler({
  database,
  runner = runWalletAnalysis,
  validateAddress
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('A valid SQLite database is required');
  }

  if (typeof runner !== 'function' ||
      typeof validateAddress !== 'function') {
    throw new Error('Runner and wallet validator are required');
  }

  let active = false;

  return async function handleWalletAnalysis(req, res) {
    const send = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(JSON.stringify(data));
    };

    if (req.method !== 'POST') {
      return send(405, { error: 'POST required' });
    }

    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0].trim().toLowerCase();

    if (contentType !== 'application/json') {
      req.resume();
      return send(415, { error: 'Content-Type must be application/json' });
    }

    const declaredLength = Number(req.headers['content-length'] || 0);

    if (declaredLength > MAX_BODY_BYTES) {
      req.resume();
      return send(413, { error: 'Request body exceeds 1 KB' });
    }

    let body = '';
    let oversized = false;

    try {
      for await (const chunk of req) {
        if (oversized) continue;
        const nextBody = body + chunk.toString("utf8");
        if (Buffer.byteLength(nextBody, "utf8") > MAX_BODY_BYTES) {
          oversized = true;
        } else {
          body = nextBody;
        }
      }
    } catch {
      return send(400, { error: 'Unable to read request body' });
    }

    if (oversized) {
      req.resume();
      return send(413, { error: 'Request body exceeds 1 KB' });
    }

    let payload;

    try {
      payload = JSON.parse(body);
    } catch {
      return send(400, { error: 'Invalid JSON request body' });
    }

    if (
      !payload ||
      Array.isArray(payload) ||
      typeof payload !== 'object' ||
      Object.keys(payload).length !== 1 ||
      typeof payload.walletAddress !== 'string'
    ) {
      return send(400, {
        error: 'Provide only one field: walletAddress'
      });
    }

    if (!validateAddress(payload.walletAddress)) {
      return send(400, { error: 'Invalid Solana wallet address' });
    }

    if (active) {
      return send(409, { error: 'Another wallet analysis is running' });
    }

    active = true;

    try {
      const report = await runner({
        walletAddress: payload.walletAddress,
        database,
        limits: { maxTransactions: MAX_TRANSACTIONS }
      });

      return send(200, {
        ok: true,
        report,
        safety: {
          transactionLimit: MAX_TRANSACTIONS,
          historicalCoverageVerified: false,
          qualifiedForWalletRanking: false,
          tradingExecuted: false
        }
      });
    } catch (error) {
      console.error('Wallet analysis request failed:', error.message);
      return send(500, { error: 'Wallet analysis failed' });
    } finally {
      active = false;
    }
  };
}
