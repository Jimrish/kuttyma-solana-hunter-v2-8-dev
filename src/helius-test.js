import fs from 'node:fs';

const env = fs.readFileSync('.env', 'utf8');
const key = env.match(/^HELIUS_API_KEY=(.+)$/m)?.[1]?.trim();

if (!key) {
  console.log('HELIUS_API_KEY missing');
  process.exit(1);
}

try {
  const response = await fetch(
    `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getHealth',
        params: []
      }),
      signal: AbortSignal.timeout(15000)
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.log('Helius HTTP status:', response.status);
    console.log('Connection test failed. Check the API key and plan.');
    process.exitCode = 1;
  } else if (data.result === 'ok') {
    console.log('Helius connection: SUCCESS');
    console.log('Solana RPC health: OK');
    console.log('Live transaction execution: DISABLED');
  } else {
    console.log('Helius RPC responded, but health check was unsuccessful.');
    console.log('RPC error code:', data.error?.code ?? 'unknown');
    process.exitCode = 1;
  }
} catch (error) {
  console.log('Helius connection failed:', error.name || 'NetworkError');
  console.log('No API key or request URL has been displayed.');
  process.exitCode = 1;
}
