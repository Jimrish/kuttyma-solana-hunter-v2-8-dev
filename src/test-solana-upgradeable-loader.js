import assert from 'node:assert/strict';

import {
  UPGRADEABLE_LOADER_ID,
  deriveProgramDataAddress,
  decodeUpgradeableProgramAccount,
  decodeProgramDataAccount
} from './solana-upgradeable-loader.js';

const programId = '11111111111111111111111111111111';
const authority = 'Vote111111111111111111111111111111111111111';

function encoded(buffer) {
  return [buffer.toString('base64'), 'base64'];
}

const programDataAddress = deriveProgramDataAddress(programId);

assert.ok(programDataAddress);

const program = Buffer.alloc(36);
program.writeUInt32LE(2, 0);
Buffer.from(programDataAddress, 'base64');

const { PublicKey } = await import('@solana/web3.js');
new PublicKey(programDataAddress).toBuffer().copy(program, 4);

assert.deepEqual(
  decodeUpgradeableProgramAccount(encoded(program)),
  { programDataAddress }
);

const data = Buffer.alloc(45);
data.writeUInt32LE(3, 0);
data.writeBigUInt64LE(123456789n, 4);
data.writeUInt8(1, 12);
new PublicKey(authority).toBuffer().copy(data, 13);

const decoded = decodeProgramDataAccount(encoded(data));

assert.equal(decoded.deploymentSlot, '123456789');
assert.equal(decoded.upgradeAuthority, authority);
assert.equal(decoded.immutable, false);

const immutable = Buffer.alloc(45);
immutable.writeUInt32LE(3, 0);
immutable.writeBigUInt64LE(987654321n, 4);
immutable.writeUInt8(0, 12);

const immutableResult = decodeProgramDataAccount(encoded(immutable));

assert.equal(immutableResult.deploymentSlot, '987654321');
assert.equal(immutableResult.upgradeAuthority, null);
assert.equal(immutableResult.immutable, true);

assert.throws(
  () => decodeUpgradeableProgramAccount(encoded(Buffer.alloc(36))),
  /not an Upgradeable Loader Program/
);

assert.throws(
  () => decodeProgramDataAccount(encoded(Buffer.alloc(20))),
  /too short/
);

const badOption = Buffer.alloc(45);
badOption.writeUInt32LE(3, 0);
badOption.writeUInt8(2, 12);

assert.throws(
  () => decodeProgramDataAccount(encoded(badOption)),
  /Invalid upgrade authority option/
);

assert.throws(
  () => decodeProgramDataAccount(['invalid', 'base64']),
  /too short/
);

console.log('PASS: ProgramData PDA derivation');
console.log('PASS: Program account state decoding');
console.log('PASS: ProgramData deployment slot decoding');
console.log('PASS: Upgrade authority decoding');
console.log('PASS: Immutable program detection');
console.log('PASS: Invalid account state rejected');
console.log('PASS: Invalid authority option rejected');
console.log('\nAll upgradeable-loader decoder tests passed.');
