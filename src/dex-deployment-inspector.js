import { getProgramAccountInfo } from './helius-provider.js';
import { DEX_REGISTRY } from './dex-registry.js';

import {
  UPGRADEABLE_LOADER_ID,
  deriveProgramDataAddress,
  decodeUpgradeableProgramAccount,
  decodeProgramDataAccount
} from './solana-upgradeable-loader.js';

const LEGACY_LOADERS = new Set([
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoader2111111111111111111111111111111111'
]);

function rpcFailure(result, error, stage) {
  return {
    ...result,
    deploymentStatus: 'RPC_ERROR',
    retryable: true,
    error: String(error?.message || error),
    failedStage: stage
  };
}

export async function inspectDexDeployment(
  entry,
  { getAccountInfo = getProgramAccountInfo } = {}
) {
  const result = {
    name: entry.name,
    programId: entry.programId,
    deploymentStatus: 'PENDING',
    protocolIdentityStatus: 'PENDING',
    deploymentVerified: false,
    automaticActivation: false,
    programDataAddress: null,
    deploymentSlot: null,
    upgradeAuthority: null,
    immutable: null,
    retryable: false,
    error: null
  };

  let programResponse;

  try {
    programResponse = await getAccountInfo(entry.programId);
  } catch (error) {
    return rpcFailure(result, error, 'PROGRAM_ACCOUNT');
  }

  const program = programResponse?.value;

  if (!program) {
    return { ...result, deploymentStatus: 'NOT_FOUND' };
  }

  if (program.executable !== true) {
    return {
      ...result,
      deploymentStatus: 'REJECTED',
      error: 'Program account is not executable'
    };
  }

  if (program.owner === UPGRADEABLE_LOADER_ID) {
    let decoded;
    let expectedAddress;

    try {
      decoded = decodeUpgradeableProgramAccount(program.data);
      expectedAddress = deriveProgramDataAddress(entry.programId);
    } catch (error) {
      return {
        ...result,
        deploymentStatus: 'INVALID_DATA',
        error: String(error?.message || error)
      };
    }

    if (decoded.programDataAddress !== expectedAddress) {
      return {
        ...result,
        deploymentStatus: 'REJECTED',
        error: 'ProgramData PDA mismatch'
      };
    }

    let dataResponse;

    try {
      dataResponse = await getAccountInfo(expectedAddress);
    } catch (error) {
      return rpcFailure(
        { ...result, programDataAddress: expectedAddress },
        error,
        'PROGRAM_DATA_ACCOUNT'
      );
    }

    const programData = dataResponse?.value;

    if (!programData) {
      return {
        ...result,
        deploymentStatus: 'NOT_FOUND',
        programDataAddress: expectedAddress,
        error: 'ProgramData account not found'
      };
    }

    if (
      programData.owner !== UPGRADEABLE_LOADER_ID ||
      programData.executable !== false
    ) {
      return {
        ...result,
        deploymentStatus: 'REJECTED',
        programDataAddress: expectedAddress,
        error: 'Invalid ProgramData owner or executable state'
      };
    }

    let metadata;

    try {
      metadata = decodeProgramDataAccount(programData.data);
    } catch (error) {
      return {
        ...result,
        deploymentStatus: 'INVALID_DATA',
        programDataAddress: expectedAddress,
        error: String(error?.message || error)
      };
    }

    return {
      ...result,
      deploymentStatus: 'DEPLOYMENT_VERIFIED',
      deploymentVerified: true,
      loader: 'UPGRADEABLE',
      programDataAddress: expectedAddress,
      deploymentSlot: metadata.deploymentSlot,
      upgradeAuthority: metadata.upgradeAuthority,
      immutable: metadata.immutable
    };
  }

  if (LEGACY_LOADERS.has(program.owner)) {
    return {
      ...result,
      deploymentStatus: 'DEPLOYMENT_VERIFIED',
      deploymentVerified: true,
      loader: 'LEGACY',
      owner: program.owner,
      metadataLimitation:
        'ProgramData metadata unavailable for legacy loader'
    };
  }

  return {
    ...result,
    deploymentStatus: 'REJECTED',
    error: 'Program account owner is not a recognized loader'
  };
}

export async function inspectDexDeployments({
  registry = DEX_REGISTRY,
  getAccountInfo = getProgramAccountInfo
} = {}) {
  const results = [];

  for (const entry of registry) {
    const result = await inspectDexDeployment(entry, { getAccountInfo });
    results.push(result);

    console.log(
      `${result.deploymentStatus}: ${result.name} | identity=${result.protocolIdentityStatus}`
    );
  }

  const count = status =>
    results.filter(item => item.deploymentStatus === status).length;

  return {
    network: 'Solana Mainnet',
    checked: results.length,
    deploymentVerified: count('DEPLOYMENT_VERIFIED'),
    rejected: count('REJECTED'),
    notFound: count('NOT_FOUND'),
    invalidData: count('INVALID_DATA'),
    rpcErrors: count('RPC_ERROR'),
    pending: count('PENDING'),
    automaticActivation: false,
    results
  };
}
