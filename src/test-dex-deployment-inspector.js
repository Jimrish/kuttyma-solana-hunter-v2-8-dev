import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';

import {
  UPGRADEABLE_LOADER_ID,
  deriveProgramDataAddress
} from './solana-upgradeable-loader.js';

import {
  inspectDexDeployment
} from './dex-deployment-inspector.js';

const programId = '11111111111111111111111111111111';
const authority = 'Vote111111111111111111111111111111111111111';
const programDataAddress = deriveProgramDataAddress(programId);

const entry = {
  name: 'Test DEX',
  programId
};

function accountData(buffer) {
  return [buffer.toString('base64'), 'base64'];
}

function makeProgram() {
  const buffer = Buffer.alloc(36);
  buffer.writeUInt32LE(2, 0);
  new PublicKey(programDataAddress).toBuffer().copy(buffer, 4);
  return accountData(buffer);
}

function makeProgramData(option = 1) {
  const buffer = Buffer.alloc(45);
  buffer.writeUInt32LE(3, 0);
  buffer.writeBigUInt64LE(123456789n, 4);
  buffer.writeUInt8(option, 12);

  if (option === 1) {
    new PublicKey(authority).toBuffer().copy(buffer, 13);
  }

  return accountData(buffer);
}

async function inspectWith(accounts) {
  return inspectDexDeployment(entry, {
    getAccountInfo: async address => ({
      value: accounts[address] ?? null
    })
  });
}

// Valid upgradeable deployment.
{
  const result = await inspectWith({
    [programId]: {
      executable: true,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgram()
    },
    [programDataAddress]: {
      executable: false,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgramData()
    }
  });

  assert.equal(result.deploymentStatus, 'DEPLOYMENT_VERIFIED');
  assert.equal(result.deploymentVerified, true);
  assert.equal(result.deploymentSlot, '123456789');
  assert.equal(result.upgradeAuthority, authority);
  assert.equal(result.protocolIdentityStatus, 'PENDING');
  assert.equal(result.automaticActivation, false);
}

// Immutable deployment.
{
  const result = await inspectWith({
    [programId]: {
      executable: true,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgram()
    },
    [programDataAddress]: {
      executable: false,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgramData(0)
    }
  });

  assert.equal(result.deploymentStatus, 'DEPLOYMENT_VERIFIED');
  assert.equal(result.immutable, true);
  assert.equal(result.upgradeAuthority, null);
}

// Missing program.
{
  const result = await inspectWith({});
  assert.equal(result.deploymentStatus, 'NOT_FOUND');
}

// Non-executable program.
{
  const result = await inspectWith({
    [programId]: {
      executable: false,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgram()
    }
  });

  assert.equal(result.deploymentStatus, 'REJECTED');
}

// Missing ProgramData.
{
  const result = await inspectWith({
    [programId]: {
      executable: true,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgram()
    }
  });

  assert.equal(result.deploymentStatus, 'NOT_FOUND');
}

// Incorrect ProgramData owner.
{
  const result = await inspectWith({
    [programId]: {
      executable: true,
      owner: UPGRADEABLE_LOADER_ID,
      data: makeProgram()
    },
    [programDataAddress]: {
      executable: false,
      owner: programId,
      data: makeProgramData()
    }
  });

  assert.equal(result.deploymentStatus, 'REJECTED');
}

// Unsupported loader.
{
  const result = await inspectWith({
    [programId]: {
      executable: true,
      owner: programId,
      data: makeProgram()
    }
  });

  assert.equal(result.deploymentStatus, 'REJECTED');
}

// RPC failure must not activate anything.
{
  const result = await inspectDexDeployment(entry, {
    getAccountInfo: async () => {
      throw new Error('Mock RPC unavailable');
    }
  });

  assert.equal(result.deploymentStatus, 'RPC_ERROR');
  assert.equal(result.deploymentVerified, false);
  assert.equal(result.protocolIdentityStatus, 'PENDING');
  assert.equal(result.automaticActivation, false);
  assert.equal(result.retryable, true);
}

// ProgramData RPC failure must also remain retryable.
{
  let calls = 0;

  const result = await inspectDexDeployment(entry, {
    getAccountInfo: async () => {
      calls++;

      if (calls === 1) {
        return {
          value: {
            executable: true,
            owner: UPGRADEABLE_LOADER_ID,
            data: makeProgram()
          }
        };
      }

      throw new Error('Mock ProgramData RPC unavailable');
    }
  });

  assert.equal(result.deploymentStatus, 'RPC_ERROR');
  assert.equal(result.failedStage, 'PROGRAM_DATA_ACCOUNT');
  assert.equal(result.retryable, true);
  assert.equal(result.deploymentVerified, false);
}

console.log('PASS: Upgradeable deployment inspection');
console.log('PASS: Immutable deployment inspection');
console.log('PASS: Missing program rejected as not found');
console.log('PASS: Non-executable program rejected');
console.log('PASS: Missing ProgramData rejected');
console.log('PASS: Incorrect ProgramData owner rejected');
console.log('PASS: Unsupported loader rejected');
console.log('PASS: RPC failure cannot activate a program');

console.log('\nAll deployment-inspector tests passed.');
