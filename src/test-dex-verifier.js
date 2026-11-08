import assert from 'node:assert/strict';
import { inspectDexInstructions } from './dex-verifier.js';

const wallet = '11111111111111111111111111111111';
const dex = 'Dex111111111111111111111111111111111111111';

const baseTx = {
  transaction: {
    message: {
      accountKeys: [
        { pubkey: wallet, signer: true },
        { pubkey: dex }
      ],
      instructions: [
        { programIdIndex: 1, accounts: [0], data: 'AQID' }
      ]
    }
  },
  meta: {
    err: null,
    innerInstructions: []
  }
};

const noAllowlist = inspectDexInstructions(baseTx, []);
assert.equal(noAllowlist.status, 'NO_ALLOWLIST');
assert.equal(noAllowlist.verifiedTrade, false);
console.log('PASS: Empty allowlist rejected');

const found = inspectDexInstructions(baseTx, [dex]);
assert.equal(found.status, 'DEX_INSTRUCTION_FOUND');
assert.equal(found.matchedPrograms.length, 1);
assert.equal(found.verifiedTrade, false);
console.log('PASS: Allowlisted instruction detected');

const unknown = inspectDexInstructions(baseTx, [
  'Unknown111111111111111111111111111111111111'
]);
assert.equal(unknown.status, 'UNSUPPORTED_PROGRAM');
console.log('PASS: Unsupported program rejected');

const failedTx = structuredClone(baseTx);
failedTx.meta.err = { InstructionError: [0, 'Custom'] };

const failed = inspectDexInstructions(failedTx, [dex]);
assert.equal(failed.status, 'FAILED');
assert.equal(failed.verifiedTrade, false);
console.log('PASS: Failed transaction rejected');

console.log('\\nAll DEX verifier tests passed.');
