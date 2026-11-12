import fs from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import { isValidTransactionSignature } from './signature-validator.js';

function readApiKey() {
  const content = fs.readFileSync('.env', 'utf8');
  const match = content.match(/^HELIUS_API_KEY=(.+)$/m);
  const key = match?.[1]?.trim();

  if (!key) throw new Error('Helius API key missing');
  return key;
}

const API_KEY = readApiKey();
const ENDPOINT =
  `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(API_KEY)}`;

let lastRequestAt = 0;

async function rpc(method, params = []) {
  const delay = Math.max(0, 500 - (Date.now() - lastRequestAt));

  if (delay) await new Promise(resolve => setTimeout(resolve, delay));

  lastRequestAt = Date.now();

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params
    }),
    signal: AbortSignal.timeout(20000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.error) {
    const error = new Error(
      `Helius RPC failed: ${data.error?.message || response.status}`
    );
    error.code = data.error?.code;
    throw error;
  }

  return data.result;
}

export function validateWalletAddress(address) {
  try {
    return new PublicKey(address).toBase58() === address;
  } catch {
    return false;
  }
}

export async function getWalletSignatures(
  address,
  { limit = 10, before } = {}
) {
  if (!validateWalletAddress(address)) {
    throw new Error('Invalid Solana wallet address');
  }

  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 10));

  const options = {
    limit: safeLimit,
    commitment: 'finalized'
  };

  if (before) options.before = before;

  const result = await rpc('getSignaturesForAddress', [
    address,
    options
  ]);

  return (result || []).map(item => ({
    signature: item.signature,
    slot: item.slot,
    blockTime: item.blockTime,
    status: item.err === null ? 'SUCCESS' : 'FAILED',
    confirmationStatus: item.confirmationStatus || null
  }));
}

export async function getFinalizedBlock(slot) {
  if (!Number.isSafeInteger(slot) || slot < 0) {
    throw new Error('Invalid Solana slot');
  }

  return rpc('getBlock', [
    slot,
    {
      commitment: 'finalized',
      encoding: 'json',
      transactionDetails: 'full',
      rewards: false,
      maxSupportedTransactionVersion: 1
    }
  ]);
}

export async function getTransaction(signature) {
  if (!isValidTransactionSignature(signature)) {
    throw new Error('Invalid Solana transaction signature');
  }

  return rpc('getTransaction', [
    signature,
    {
      encoding: 'jsonParsed',
      commitment: 'finalized',
      maxSupportedTransactionVersion: 1
    }
  ]);
}


export async function getProgramAccountInfo(address) {
  if (!validateWalletAddress(address)) {
    throw new Error('Invalid Solana program address');
  }

  return rpc('getAccountInfo', [
    address,
    {
      commitment: 'finalized',
      encoding: 'base64'
    }
  ]);
}

export const heliusProviderStatus = () => ({
  provider: 'Helius',
  network: 'Solana Mainnet',
  connected: true,
  transactionSigningEnabled: false,
  liveTradingEnabled: false
});

// Read-only SPL Token / Token-2022 account discovery.
const TOKEN_PROGRAMS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
]);

export async function getTokenAccountsByOwner(owner, programId) {
  if (!validateWalletAddress(owner)) {
    throw new Error('Invalid wallet owner address');
  }

  if (!TOKEN_PROGRAMS.has(programId)) {
    throw new Error('Unsupported token program');
  }

  return rpc('getTokenAccountsByOwner', [
    owner,
    { programId },
    {
      commitment: 'finalized',
      encoding: 'jsonParsed'
    }
  ]);
}
