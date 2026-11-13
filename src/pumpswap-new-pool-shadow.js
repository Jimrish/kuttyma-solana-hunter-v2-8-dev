import { Connection, PublicKey } from '@solana/web3.js';
import fs from 'node:fs';

const PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const CREATE_POOL = 'e992d18ecf6840bc';
const DURATION = 30 * 60 * 1000;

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
let processing = false;
let stopped = false;
let detected = 0;
let failed = 0;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function keysFor(tx) {
  const message = tx.transaction.message;
  const loaded = tx.meta?.loadedAddresses || {
    writable: [], readonly: []
  };

  return [
    ...message.staticAccountKeys,
    ...loaded.writable,
    ...loaded.readonly
  ].map(k => k.toBase58());
}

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
      const rateLimited = /429|Too Many Requests/i.test(message);

      if (!rateLimited || attempt === 4) throw error;

      const delay = Math.min(2000 * (2 ** attempt), 30000);
      console.log(`RPC rate limited; retrying in ${delay / 1000}s`);
      await sleep(delay);
    }
  }

  return null;
}

async function inspect(signature) {
  const tx = await getTransaction(signature);

  if (!tx || tx.meta?.err) return;

  const keys = keysFor(tx);
  const message = tx.transaction.message;

  for (const group of tx.meta?.innerInstructions || []) {
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== PROGRAM) continue;

      const data = decode58(ix.data);
      const discriminator = data.subarray(0, 8).toString('hex');

      if (discriminator !== CREATE_POOL) continue;

      const accounts = ix.accounts.map(i => keys[i]);

      if (accounts.length < 18) {
        console.log('Unexpected CreatePool account layout:', accounts.length);
        continue;
      }

      const pool = accounts[0];
      const baseVault = accounts[9];
      const quoteVault = accounts[10];

      const postBalances = tx.meta?.postTokenBalances || [];

      const balanceFor = address => {
        const entry = postBalances.find(
          b => keys[b.accountIndex] === address
        );

        return entry ? {
          mint: entry.mint,
          amount: entry.uiTokenAmount.uiAmountString,
          decimals: entry.uiTokenAmount.decimals
        } : null;
      };

      detected++;

      console.log('\n================================');
      console.log('NEW PUMPSWAP POOL DETECTED');
      console.log('================================');
      console.log('Signature:', signature);
      console.log('Slot:', tx.slot);
      console.log('Time:', tx.blockTime
        ? new Date(tx.blockTime * 1000).toISOString()
        : 'Unavailable');
      console.log('Pool:', pool);
      console.log('Base mint:', accounts[3]);
      console.log('Quote mint:', accounts[4]);
      console.log('LP mint:', accounts[5]);
      console.log('Base vault:', baseVault);
      console.log('Quote vault:', quoteVault);
      console.log('Transaction-end base reserve:', balanceFor(baseVault));
      console.log('Transaction-end quote reserve:', balanceFor(quoteVault));
      console.log('Discriminator:', discriminator);
      console.log('================================\n');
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
        await inspect(signature);
      } catch (error) {
        failed++;
        console.error('Transaction inspection failed:', error.message);
      }

      // Keep RPC calls spaced out.
      await sleep(1200);
    }
  } finally {
    processing = false;
    if (queue.length && !stopped) void worker();
  }
}

async function main() {
  console.log('KUTTYMA PUMPSWAP NEW POOL SHADOW');
  console.log('Mode: READ ONLY');
  console.log('Filter: exact CreatePool instruction log');
  console.log('Duration: 30 minutes');
  console.log('Database writes: NONE');
  console.log('Live trading: DISABLED');

  const subscription = await connection.onLogs(
    new PublicKey(PROGRAM),
    event => {
      if (event.err || seen.has(event.signature)) return;

      // Filter before making any transaction RPC request.
      const isCreatePool = event.logs.some(
        line => line.includes('Instruction: CreatePool')
      );

      if (!isCreatePool) return;

      seen.add(event.signature);
      queue.push(event.signature);
      void worker();
    },
    'confirmed'
  );

  console.log('Subscription active:', subscription);
  console.log('Waiting for PumpSwap CreatePool events...');

  const finish = async () => {
    if (stopped) return;
    stopped = true;

    try {
      await connection.removeOnLogsListener(subscription);
    } catch (error) {
      console.error('Unsubscribe error:', error.message);
    }

    console.log('\nSHADOW TEST SUMMARY');
    console.log('Candidate signatures:', seen.size);
    console.log('Pools detected:', detected);
    console.log('Inspection failures:', failed);
    console.log('Pending queue:', queue.length);
    console.log('Database writes: 0');
    console.log('Live trades: 0');
    process.exit(0);
  };

  const timer = setTimeout(finish, DURATION);

  process.on('SIGINT', () => {
    clearTimeout(timer);
    void finish();
  });
}

main().catch(error => {
  console.error('FATAL:', error);
  process.exit(1);
});
