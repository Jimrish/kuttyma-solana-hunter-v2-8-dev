import { getDexScreenerMarketData } from './dexscreener-market-data.js';
import { getSolanaTokenPrices } from './paper-price-provider.js';
import { CONFIG } from './config.js';

const t = CONFIG.trading;

if (
  t.mode !== 'PAPER' ||
  t.liveTradingEnabled ||
  t.transactionSigningEnabled
) {
  throw new Error('PAPER safety configuration required');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const delay = () => 5000 + Math.floor(Math.random() * 25001);

const positions = new Map();
const attempted = new Set();
const trades = [];

const started = Date.now();
const deadline = started + 30 * 60_000;
let errors = 0;

function qualified(p) {
  const liq = Number(p.liquidityUsd);
  const m5 = Number(p.priceChangePct?.m5);
  const h1 = Number(p.priceChangePct?.h1);
  const vol = Number(p.volumeUsd?.m5);
  const buys = Number(p.transactions?.m5?.buys);
  const sells = Number(p.transactions?.m5?.sells);

  return liq >= 10000 &&
    m5 >= 0.5 && m5 <= 10 &&
    h1 > 0 &&
    vol >= 1000 &&
    buys > sells;
}

async function quote(token, pool) {
  const r = await getSolanaTokenPrices([token], {
    minLiquidityUsd: 10000,
    requiredPoolAddresses: { [token]: pool }
  });

  const q = r?.prices?.[token];
  const age = Date.now() - Date.parse(r?.fetchedAt || '');

  if (
    !q ||
    q.pairAddress !== pool ||
    !Number.isFinite(age) ||
    age < -5000 ||
    age > 15000 ||
    !(Number(q.priceUsd) > 0) ||
    !(Number(q.liquidityUsd) >= 10000)
  ) return null;

  return Number(q.priceUsd);
}

function exitReason(p, market, now) {
  const change = (market / p.entryPrice - 1) * 100;
  const held = now - p.opened;

  if (change <= -t.stopLossPct) return 'STOP_LOSS';
  if (change >= t.takeProfitPct) return 'TAKE_PROFIT';
  if (held >= t.maxHoldMinutes * 60000) return 'MAX_HOLD_TIME';

  return null;
}

function close(p, market, reason) {
  const exitPrice = market * (1 - t.slippagePct / 100);
  const gross = p.quantity * exitPrice;
  const net = gross * (1 - t.feePctPerSide / 100);
  const pnl = net - p.cost;

  const trade = {
    symbol: p.symbol,
    reason,
    pnl: Number(pnl.toFixed(4)),
    pct: Number((100 * pnl / p.cost).toFixed(2)),
    heldSeconds: Math.round((Date.now() - p.opened) / 1000)
  };

  trades.push(trade);
  positions.delete(p.token);

  console.log('EXIT', JSON.stringify(trade));
}

async function monitor() {
  for (const p of [...positions.values()]) {
    try {
      const market = await quote(p.token, p.pool);
      if (!market) continue;

      const reason = exitReason(p, market, Date.now());
      if (!reason) continue;

      console.log('EXIT_TRIGGER', p.symbol, reason);

      await sleep(delay());

      const fresh = await quote(p.token, p.pool);
      if (!fresh) {
        console.log('EXIT_WAIT_NO_EXACT_POOL_QUOTE', p.symbol);
        continue;
      }

      const confirmed = exitReason(p, fresh, Date.now());

      if (confirmed) {
        close(p, fresh, confirmed);
      } else {
        console.log('EXIT_TRIGGER_CLEARED', p.symbol);
      }
    } catch (e) {
      errors++;
      console.log('MONITOR_ERROR', p.symbol, e.message);
    }
  }
}

async function discover() {
  const data = await getDexScreenerMarketData({ force: true });
  const pairs = data?.pairs || [];
  const candidates = pairs.filter(qualified);

  console.log(
    new Date().toISOString(),
    'pairs=', pairs.length,
    'qualified=', candidates.length,
    'open=', positions.size,
    'completed=', trades.length
  );

  for (const p of candidates) {
    if (positions.size >= t.maxOpenPositions) break;

    const token = p.tokenAddress;
    const pool = p.pairAddress;

    if (!token || !pool ||
        attempted.has(token) ||
        positions.has(token)) continue;

    // Preserve the original 5–30 second execution delay.
    await sleep(delay());

    try {
      // Confirm that the same token and pool still qualify.
      const latest = await getDexScreenerMarketData({ force: true });
      const current = latest?.pairs?.find(x =>
        x.tokenAddress === token &&
        x.pairAddress === pool
      );

      if (!current || !qualified(current)) {
        console.log('SKIP_SIGNAL_EXPIRED', p.symbol || token);
        continue;
      }

      const market = await quote(token, pool);

      if (!market) {
        console.log('RETRY_NEXT_CYCLE_NO_QUOTE', p.symbol || token);
        continue;
      }

      const notional = t.positionSizeUsd;
      const entryPrice = market * (1 + t.slippagePct / 100);
      const cost = notional * (1 + t.feePctPerSide / 100);

      const position = {
        token,
        pool,
        symbol: current.symbol || token.slice(0, 8),
        entryPrice,
        quantity: notional / entryPrice,
        cost,
        opened: Date.now()
      };

      positions.set(token, position);
      attempted.add(token);

      console.log('ENTRY', JSON.stringify({
        symbol: position.symbol,
        pool,
        entryPrice,
        cost
      }));

    } catch (e) {
      errors++;
      console.log('ENTRY_ERROR', p.symbol || token, e.message);
    }
  }
}

console.log('SHADOW PAPER TEST STARTED');
console.log('Duration: 30 minutes');
console.log('No database writes; no real transactions');
console.log('Entry and exit require exact originating pool');

let nextDiscovery = 0;

while (Date.now() < deadline) {
  await monitor();

  if (Date.now() >= nextDiscovery &&
      Date.now() < deadline) {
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

const wins = trades.filter(x => x.pnl > 0);
const losses = trades.filter(x => x.pnl < 0);
const net = trades.reduce((s, x) => s + x.pnl, 0);

console.log('COMPLETED TRADE SUMMARY', {
  completedTrades: trades.length,
  wins: wins.length,
  losses: losses.length,
  winRatePct: trades.length
    ? Number((wins.length / trades.length * 100).toFixed(2))
    : 0,
  netRealizedPnlUsd: Number(net.toFixed(4)),
  profitFactor: losses.length
    ? Number((
        wins.reduce((s, x) => s + x.pnl, 0) /
        Math.abs(losses.reduce((s, x) => s + x.pnl, 0))
      ).toFixed(3))
    : null,
  errors
});

console.log('\n=== OPEN POSITIONS AT TEST END ===');

for (const p of positions.values()) {
  try {
    const market = await quote(p.token, p.pool);

    if (!market) {
      console.log('UNPRICED_POSITION', p.symbol);
      continue;
    }

    const exitPrice = market * (1 - t.slippagePct / 100);
    const netProceeds =
      p.quantity * exitPrice * (1 - t.feePctPerSide / 100);
    const unrealizedPnl = netProceeds - p.cost;

    console.log('OPEN_POSITION', {
      symbol: p.symbol,
      heldMinutes: Number(
        ((Date.now() - p.opened) / 60000).toFixed(2)
      ),
      unrealizedPnlUsd: Number(unrealizedPnl.toFixed(4))
    });
  } catch (e) {
    console.log('FINAL_MARK_ERROR', p.symbol, e.message);
  }
}

console.log('SHADOW TEST FINISHED');
