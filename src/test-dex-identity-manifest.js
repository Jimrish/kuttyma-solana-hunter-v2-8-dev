import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';

import { DEX_REGISTRY } from './dex-registry.js';

import {
  DEX_IDENTITY_MANIFEST,
  validateDexIdentityManifest
} from './dex-identity-manifest.js';

assert.equal(DEX_IDENTITY_MANIFEST.length, 9);
assert.equal(DEX_REGISTRY.length, 9);

const results = validateDexIdentityManifest();

assert.equal(results.length, 9);
assert.ok(results.every(item => item.valid));

for (const item of DEX_IDENTITY_MANIFEST) {
  assert.equal(
    new PublicKey(item.programId).toBase58(),
    item.programId
  );

  assert.ok(item.officialSources.length > 0);

  assert.ok(
    item.officialSources.every(url => url.startsWith('https://'))
  );

  assert.equal(
    item.identityStatus,
    'DOCUMENTED_PENDING_FINAL_VERIFICATION'
  );
}

assert.equal(
  DEX_IDENTITY_MANIFEST.find(
    item => item.name === 'Jupiter Swap V6'
  ).role,
  'ROUTER'
);

assert.equal(
  DEX_IDENTITY_MANIFEST.filter(
    item => item.role === 'BONDING_CURVE'
  ).length,
  2
);

console.log('PASS: Nine identity records exist');
console.log('PASS: All nine program IDs match canonical registry');
console.log('PASS: All nine addresses are valid Solana public keys');
console.log('PASS: All records contain HTTPS evidence references');
console.log('PASS: Jupiter correctly classified as ROUTER');
console.log('PASS: Bonding-curve protocols correctly classified');
console.log('PASS: No protocol automatically marked VERIFIED');

console.log('\nAll DEX identity manifest tests passed.');
