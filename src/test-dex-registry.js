import assert from 'node:assert/strict';
import {
  DEX_REGISTRY,
  validateRegistryAddresses,
  getVerifiedDexProgramIds
} from './dex-registry.js';

const results = validateRegistryAddresses();

assert.equal(DEX_REGISTRY.length, 9);
assert.equal(results.length, 9);
assert.ok(results.every(item => item.validAddress));
assert.ok(results.every(
  item => item.verificationStatus === 'PENDING_ONCHAIN_CHECK'
));
assert.equal(getVerifiedDexProgramIds().length, 0);

console.log('PASS: All 9 registry addresses are valid Solana public keys');
console.log('PASS: All entries remain pending on-chain verification');
console.log('PASS: No unverified program enters the active allowlist');
console.log('\nDEX registry tests passed.');
