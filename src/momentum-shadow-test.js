import { getDexScreenerMarketData } from './dexscreener-market-data.js';
import { getSolanaTokenPrices } from './paper-price-provider.js';
import { CONFIG } from './config.js';

const t = CONFIG.trading;
if (t.mode !== 'PAPER' || t.liveTradingEnabled ||
    t.transactionSigningEnabled) {
  throw new Error('PAPER safety configuration required');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const delay = () => 5000 + Math.floor(Math.random() * 25001);
const positions = new Map();
const attempted = new Set();
const trades = [];
const started = Date.now();
const deadline = started + 30 * 60_000;
let errors = 0;

async function quote(token, pool) {
  const r = await getSolanaTokenPrices([token], {
    minLiquidityUsd: 10000,
    requiredPoolAddresses: { [token]: pool }
  });
  const q = r?.prices?.[token];
  const age = Date.now() - Date.parse(r?.fetchedAt || '');
  if (!q || q.pairAddress !== pool ||
      !Number.isFinite(age) || age < -5000 || age > 15000 ||
      !(Number(q.priceUsd) > 0) ||
      !(Number(q.liquidityUsd) >= 10000)) return null;
  return Number(q.priceUsd);
}

function close(p, market, reason) {
  const exitPrice = market * (1 - t.slippagePct / 100);
  const gross = p.quantity * exitPrice;
  const net = gross * (1 - t.feePctPerSide / 100);
  const pnl = net - p.cost;
  trades.push({
    symbol: p.symbol, reason,
    pnl: Number(pnl.toFixed(4)),
    pct: Number((100 * pnl / p.cost).toFixed(2)),
    heldSeconds: Math.round((Date.now() - p.opened) / 1000)
  });
  positions.delete(p.token);
  console.log('EXIT', p.symbol, reason,
    'PnL=$' + pnl.toFixed(3));
}

async function monitor() {
  for (const p of [...positions.values()]) {
    try {
      const market = await quote(p.token, p.pool);
      if (!market) continue;
      const change = (market / p.entryPrice - 1) * 100;
      const held = Date.now() - p.opened;
      const reason =
        change <= -t.stopLossPct ? 'STOP_LOSS' :
        change >= t.takeProfitPct ? 'TAKE_PROFIT' :
        held >= t.maxHoldMinutes * 60000 ? 'MAX_HOLD_TIME' :
        null;
      if (reason) {
        await sleep(delay());
        const fresh = await quote(p.token, p.pool);
        if (fresh) close(p, fresh, reason);
      }
    } catch (e) {
      errors++;
      console.log('MONITOR_ERROR', p.symbol, e.message);
    }
  }
}

function qualified(p) {
  const liq = Number(p.liquidityUsd);
  const m5 = Number(p.priceChangePct?.m5);
  const h1 = Number(p.priceChangePct?.h1);
  const vol = Number(p.volumeUsd?.m5);
  const buys = Number(p.transactions?.m5?.buys);
  const sells = Number(p.transactions?.m5?.sells);
  return liq >= 10000 &&
    m5 >= 0.5 && m5 <= 10 &&
    h1 > 0 && vol >= 1000 && buys > sells;
}

async function discover() {
  const data = await getDexScreenerMarketData({ force: true });
  const pairs = Array.isArray(data) ? data :
    data?.pairs || data?.data?.pairs || [];
  const candidates = pairs.filter(qualified);
  console.log(new Date().toISOString(),
    'pairs=', pairs.length, 'qualified=', candidates.length,
    'open=', positions.size);

  for (const p of candidates) {
    if (positions.size >= t.maxOpenPositions) break;
    const token = p.tokenAddress || p.baseTokenAddress ||
      p.baseToken?.address;
    const pool = p.pairAddress;
    if (!token || !pool || attempted.has(token)) continue;
    attempted.add(token);
    await sleep(delay());
    try {
      const market = await quote(token, pool);
      if (!market) {
        console.log('SKIP_NO_EXACT_POOL_QUOTE', p.symbol || token);
        continue;
      }
      const entryPrice = market * (1 + t.slippagePct / 100);
      const notional = t.positionSizeUsd;
      const cost = notional * (1 + t.feePctPerSide / 100);
      const position = {
        token, pool, symbol: p.symbol || token.slice(0, 8),
        entryPrice, quantity: notional / entryPrice,
        cost, opened: Date.now()
      };
      positions.set(token, position);
      console.log('ENTRY', position.symbol,
        'price=', entryPrice, 'cost=$' + cost.toFixed(2));
    } catch (e) {
      errors++;
      console.log('ENTRY_ERROR', e.message);
    }
  }
}

console.log('SHADOW PAPER TEST STARTED — NO DATABASE WRITES');
console.log('Duration: 30 minutes; exact-pool pricing');
let nextDiscovery = 0;

while (Date.now() < deadline) {
  await monitor();
  if (Date.now() >= nextDiscovery) {
    try {
      await discover();
    } catch (e) {
      errors++;
      console.log('DISCOVERY_ERROR', e.message);
    }
    nextDiscovery = Date.now() + 60000;
  }
  await sleep(10000);
}

console.log('\n=== 30-MINUTE SHADOW RESULTS ===');
console.table(trades);
console.log({
  completedTrades: trades.length,
  wins: trades.filter(x => x.pnl > 0).length,
  netPnlUsd: Number(trades.reduce((s, x) => s + x.pnl, 0).toFixed(4)),
  stillOpen: positions.size,
  errors
});
console.log('OPEN POSITIONS — not counted as realized P&L');
console.table([...positions.values()].map(p => ({
  symbol: p.symbol,
  entryPrice: p.entryPrice,
  heldMinutes: ((Date.now() - p.opened) / 60000).toFixed(1)
})));
