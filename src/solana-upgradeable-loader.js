import { PublicKey } from '@solana/web3.js';

export const UPGRADEABLE_LOADER_ID =
  'BPFLoaderUpgradeab1e11111111111111111111111';

function decodeAccountData(data) {
  if (
    !Array.isArray(data) ||
    data[1] !== 'base64' ||
    typeof data[0] !== 'string'
  ) {
    throw new Error('Invalid base64 account data');
  }

  const buffer = Buffer.from(data[0], 'base64');

  if (buffer.length < 4) {
    throw new Error('Account data too short');
  }

  return buffer;
}

export function deriveProgramDataAddress(programId) {
  const program = new PublicKey(programId);
  const loader = new PublicKey(UPGRADEABLE_LOADER_ID);

  return PublicKey.findProgramAddressSync(
    [program.toBuffer()],
    loader
  )[0].toBase58();
}

export function decodeUpgradeableProgramAccount(data) {
  const buffer = decodeAccountData(data);

  if (buffer.length !== 36) {
    throw new Error('Invalid Program account data length');
  }

  const state = buffer.readUInt32LE(0);

  if (state !== 2) {
    throw new Error('Account is not an Upgradeable Loader Program');
  }

  const programDataAddress = new PublicKey(
    buffer.subarray(4, 36)
  ).toBase58();

  return { programDataAddress };
}

export function decodeProgramDataAccount(data) {
  const buffer = decodeAccountData(data);

  if (buffer.length < 45) {
    throw new Error('ProgramData account data too short');
  }

  const state = buffer.readUInt32LE(0);

  if (state !== 3) {
    throw new Error('Account is not a ProgramData account');
  }

  const deploymentSlot = buffer.readBigUInt64LE(4);
  const authorityOption = buffer.readUInt8(12);

  if (authorityOption !== 0 && authorityOption !== 1) {
    throw new Error('Invalid upgrade authority option');
  }

  const upgradeAuthority = authorityOption === 1
    ? new PublicKey(buffer.subarray(13, 45)).toBase58()
    : null;

  return {
    deploymentSlot: deploymentSlot.toString(),
    upgradeAuthority,
    immutable: upgradeAuthority === null
  };
}
