import { Connection, PublicKey } from '@solana/web3.js';
import { scorePoolMomentum, rankPoolMomentum } from './momentum-scoring-engine.js';
import fs from 'node:fs';
import { createMomentumOutcomeTracker } from './momentum-outcome-tracker.js';

const PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const CREATE_POOL = 'e992d18ecf6840bc';
const WSOL = 'So11111111111111111111111111111111111111112';

const DURATION = 30 * 60 * 1000;
const RPC_SPACING = 1200;
const MAX_QUEUE = 100;
const outcomeTracker = createMomentumOutcomeTracker();

const key = fs.readFileSync('.env', 'utf8')
  .match(/^HELIUS_API_KEY=(.+)$/m)?.[1]?.trim();

if (!key) throw new Error('HELIUS_API_KEY missing');

const connection = new Connection(
  `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`,
  {
    commitment: 'confirmed',
    disableRetryOnRateLimit: true
  }
);

const seen = new Set();
const queue = [];
const pools = new Map();
const vaultSubscriptions = new Map();

let processing = false;
let stopped = false;
let subscription = null;
let detected = 0;
let failed = 0;
let skipped = 0;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function decode58(value) {
  const alphabet =
    '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

  let n = 0n;
  for (const c of value) {
    const digit = alphabet.indexOf(c);
    if (digit < 0) throw new Error('Invalid base58');
    n = n * 58n + BigInt(digit);
  }

  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');

  let zeros = 0;
  while (value[zeros] === '1') zeros++;

  return Buffer.concat([Buffer.alloc(zeros), body]);
}

function keysFor(tx) {
  const message = tx.transaction.message;
  const loaded = tx.meta?.loadedAddresses || {
    writable: [],
    readonly: []
  };

  return [
    ...message.staticAccountKeys,
    ...loaded.writable,
    ...loaded.readonly
  ].map(k => typeof k === 'string' ? k : k.toBase58());
}

async function getTransaction(signature) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const tx = await connection.getTransaction(signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 1
      });

      if (tx) return tx;
      await sleep(1000);
    } catch (error) {
      const message = error.message || String(error);
      if (!/429|Too Many Requests/i.test(message) || attempt === 4) {
        throw error;
      }

      const delay = Math.min(2000 * (2 ** attempt), 30000);
      console.log(`RPC rate limited; retrying in ${delay / 1000}s`);
      await sleep(delay);
    }
  }

  return null;
}

function readTokenAccount(accountInfo) {
  const data = accountInfo?.data;
  if (!Buffer.isBuffer(data) || data.length < 72) return null;

  return {
    mint: new PublicKey(data.subarray(0, 32)).toBase58(),
    tokenOwner: new PublicKey(data.subarray(32, 64)).toBase58(),
    raw: data.readBigUInt64LE(64)
  };
}

function formatRaw(raw, decimals) {
  const negative = raw < 0n;
  const absolute = negative ? -raw : raw;
  const scale = 10n ** BigInt(decimals);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(decimals, '0');
  const value = decimals ? `${whole}.${fraction}` : whole.toString();
  return negative ? `-${value}` : value;
}

function subscribeVault(pool, role, address, mint, decimals) {
  if (vaultSubscriptions.has(address)) {
    console.log('[VAULT ADDRESS COLLISION]', role, address);
    return;
  }

  console.log('[VAULT SUBSCRIBE REQUEST]', role, address, 'mint:', mint, 'decimals:', decimals);

  const state = {
    pool: pool.pool,
    role,
    mint,
    decimals,
    lastRaw: null,
    updates: 0,
    netChange: 0n,
    inflow: 0n,
    outflow: 0n,
      history: []
  };

  vaultSubscriptions.set(address, state);

  try {
    const id = connection.onAccountChange(
      new PublicKey(address),
      accountInfo => {
        const parsed = readTokenAccount(accountInfo);
        if (!parsed || parsed.mint !== mint) {
          console.log('Vault update rejected:', role, address);
          return;
        }

        if (state.lastRaw === null) {
          state.lastRaw = parsed.raw;
          state.history.push({ ts: Date.now(), delta: 0, reserve: Number(parsed.raw) / (10 ** decimals) });
          console.log(
            `[VAULT INITIAL] ${role} ${pool.pool}: ${formatRaw(parsed.raw, decimals)}`
          );
          return;
        }

        const delta = parsed.raw - state.lastRaw;
        state.lastRaw = parsed.raw;
        state.updates++;
        state.netChange += delta;
        const eventTime = Date.now();
        state.history.push({ ts: eventTime, delta: Number(delta) / (10 ** decimals), reserve: Number(parsed.raw) / (10 ** decimals) });
        while (state.history.length && state.history[0].ts < eventTime - 240000) state.history.shift();

        if (delta > 0n) state.inflow += delta;
        if (delta < 0n) state.outflow += -delta;

        if (delta === 0n) return;

        console.log('\n[POOL VAULT CHANGE]');
        console.log('Pool:', pool.pool);
        console.log('Token:', pool.baseMint);
        console.log('Vault:', role);
        console.log('Change:', `${delta > 0n ? '+' : '-'}${formatRaw(delta, decimals)}`);
        console.log('Current reserve:', formatRaw(parsed.raw, decimals));
        if (role === 'QUOTE') {
          console.log(
            'Interpretation:',
            delta > 0n ? 'QUOTE INFLOW' : 'QUOTE OUTFLOW'
          );
        }
        console.log('================================');
      },
      'confirmed'
    );

    state.subscriptionId = id;
    console.log('[VAULT SUBSCRIBED]', role, address, 'subscription:', id);
  } catch (error) {
    console.error(`Vault subscription failed (${role}):`, error.message);
  }
}

function postBalance(tx, keys, address) {
  const index = keys.indexOf(address);
  if (index < 0) return null;

  const entries = (tx.meta.postTokenBalances || [])
    .filter(item => item.accountIndex === index);

  if (entries.length !== 1) return null;

  const item = entries[0];
  const raw = item.uiTokenAmount?.amount;

  if (!/^\d+$/.test(raw ?? '')) return null;

  return {
    mint: item.mint,
    decimals: item.uiTokenAmount.decimals,
    raw: BigInt(raw)
  };
}

async function inspectCreatePool(signature) {
  const tx = await getTransaction(signature);
  if (!tx || tx.meta?.err) return;

  const keys = keysFor(tx);

  for (const group of tx.meta.innerInstructions || []) {
    for (const ix of group.instructions || []) {
      if (keys[ix.programIdIndex] !== PROGRAM) continue;

      let data;
      try {
        data = decode58(ix.data);
      } catch {
        continue;
      }

      if (data.subarray(0, 8).toString('hex') !== CREATE_POOL) continue;

      const accounts = (ix.accounts || []).map(i => keys[i] || null);
      if (accounts.length < 18 || accounts.slice(0, 11).some(x => !x)) {
        console.log('CreatePool skipped: incomplete account layout');
        continue;
      }

      const poolAddress = accounts[0];
      if (pools.has(poolAddress)) continue;

      const baseMint = accounts[3];
      const quoteMint = accounts[4];
      const baseVault = accounts[9];
      const quoteVault = accounts[10];

      const baseBalance = postBalance(tx, keys, baseVault);
      const quoteBalance = postBalance(tx, keys, quoteVault);

      const pool = {
        pool: poolAddress,
        baseMint,
        quoteMint,
        baseVault,
        quoteVault,
        createdAt: tx.blockTime
          ? tx.blockTime * 1000
          : Date.now(),
        baseDecimals: baseBalance?.decimals ?? null,
        quoteDecimals: quoteBalance?.decimals ?? null
      };

      pools.set(poolAddress, pool);
      detected++;

      console.log('\n================================');
      console.log('NEW PUMPSWAP POOL DETECTED');
      console.log('================================');
      console.log('Pool:', poolAddress);
      console.log('Base mint:', baseMint);
      console.log('Quote mint:', quoteMint);
      console.log('Base vault:', baseVault);
      console.log('Quote vault:', quoteVault);
      console.log('Initial base reserve:',
        baseBalance
          ? formatRaw(baseBalance.raw, baseBalance.decimals)
          : 'Unavailable');
      console.log('Initial quote reserve:',
        quoteBalance
          ? formatRaw(quoteBalance.raw, quoteBalance.decimals)
          : 'Unavailable');
      console.log('Creation signature:', signature);
      console.log('================================\n');

      console.log('[POOL VAULT METADATA]', poolAddress);
      console.log('BASE:', baseVault, baseBalance);
      console.log('QUOTE:', quoteVault, quoteBalance);

      if (baseBalance) {
        subscribeVault(pool, 'BASE', baseVault, baseMint, baseBalance.decimals);
      } else {
        console.log('Base vault subscription skipped: decimals unavailable');
      }

      if (quoteBalance) {
        subscribeVault(pool, 'QUOTE', quoteVault, quoteMint, quoteBalance.decimals);
      } else {
        console.log('Quote vault subscription skipped: decimals unavailable');
      }
    }
  }
}

async function worker() {
  if (processing) return;
  processing = true;

  try {
    while (queue.length && !stopped) {
      const signature = queue.shift();

      try {
        await inspectCreatePool(signature);
      } catch (error) {
        failed++;
        console.error('Pool inspection failed:', error.message);
      }

      await sleep(RPC_SPACING);
    }
  } finally {
    processing = false;
    if (queue.length && !stopped) void worker();
  }
}

async function snapshot() {
  console.log('\n========== POOL FLOW SNAPSHOT ==========');
  console.log('Pools tracked:', pools.size);
  console.log('Pending creation transactions:', queue.length);

  const rankedCandidates = [];

  for (const pool of pools.values()) {
    const momentum = scorePoolMomentum({
      pool,
      baseState: vaultSubscriptions.get(pool.baseVault),
      quoteState: vaultSubscriptions.get(pool.quoteVault)
    });
    if (momentum) rankedCandidates.push(momentum);

    const age = ((Date.now() - pool.createdAt) / 60000).toFixed(1);
    console.log('\nPool:', pool.pool);
    console.log('Token:', pool.baseMint);
    console.log('Age:', `${age} minutes`);

    for (const address of [pool.baseVault, pool.quoteVault]) {
      const state = vaultSubscriptions.get(address);
      if (!state) continue;

      console.log(`${state.role} updates:`, state.updates);
      console.log(`${state.role} inflow:`,
        formatRaw(state.inflow, state.decimals));
      console.log(`${state.role} outflow:`,
        formatRaw(state.outflow, state.decimals));
      console.log(`${state.role} net change:`,
        formatRaw(state.netChange, state.decimals));
    }
  }

  const ranking = rankPoolMomentum(rankedCandidates);

  await outcomeTracker.observe(ranking);
  console.log('\n========== EARLY MOMENTUM RANKING ==========');
  if (!ranking.length) console.log('No scorable pools yet.');

  ranking.forEach((item, index) => {
    console.log(`\n#${index + 1} SCORE: ${item.score}/100 [${item.confidence}]`);
    console.log('Pool:', item.pool);
    console.log('Token:', item.tokenAddress);
    console.log('Quote mint:', item.quoteMint);
    console.log('Age minutes:', item.ageMinutes);
    console.log('Metrics:', JSON.stringify(item.metrics));
  });

  console.log('============================================');
  console.log('========================================\n');
}

async function main() {
  console.log('KUTTYMA PUMPSWAP POOL FLOW SHADOW');
  console.log('Mode: READ ONLY');
  console.log('Duration: 30 minutes');
  console.log('Filter: exact CreatePool instruction log');
  console.log('Tracking: discovered pool vault accounts');
  console.log('Database writes: NONE');
  console.log('Live trading: DISABLED');
  console.log('Existing strategy: UNCHANGED');

  subscription = await connection.onLogs(
    new PublicKey(PROGRAM),
    event => {
      if (stopped || event.err || seen.has(event.signature)) return;

      if (!event.logs.some(line =>
        line.includes('Instruction: CreatePool')
      )) return;

      seen.add(event.signature);

      if (queue.length >= MAX_QUEUE) {
        skipped++;
        return;
      }

      queue.push(event.signature);
      void worker();
    },
    'confirmed'
  );

  console.log('Pool discovery subscription active:', subscription);
  console.log('Waiting for new pool creation events...\n');

  const snapshotTimer = setInterval(() => {

    void snapshot().catch(error => console.error('SNAPSHOT_ERROR:', error.message));

  }, 60000);

  let finished = false;

  const finish = async () => {
    if (finished) return;
    finished = true;
    stopped = true;

    clearInterval(snapshotTimer);

    try {
      await connection.removeOnLogsListener(subscription);
    } catch (error) {
      console.error('Pool listener unsubscribe error:', error.message);
    }

    for (const state of vaultSubscriptions.values()) {
      if (state.subscriptionId !== undefined) {
        try {
          await connection.removeAccountChangeListener(state.subscriptionId);
        } catch {}
      }
    }

    await snapshot();

    console.log('SHADOW TEST SUMMARY');
    console.log('Candidate signatures:', seen.size);
    console.log('Pools discovered:', detected);
    console.log('Vault accounts subscribed:', vaultSubscriptions.size);
    console.log('Inspection failures:', failed);
    console.log('Skipped queue overflow:', skipped);
    console.log('Pending queue:', queue.length);
    console.log('Database writes: 0');
    console.log('Live trades: 0');
    console.log('Outcome tracker:', JSON.stringify(outcomeTracker.summary()));

    process.exit(0);
  };

  const timer = setTimeout(() => void finish(), DURATION);

  process.on('SIGINT', () => {
    clearTimeout(timer);
    void finish();
  });
}

main().catch(error => {
  console.error('FATAL:', error);
  process.exit(1);
});
