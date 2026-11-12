import { PublicKey } from '@solana/web3.js';

import { DEX_REGISTRY } from '../dex-registry.js';
import { getProgramAccountInfo } from '../helius-provider.js';

const BPF_LOADERS = new Set([
  'BPFLoader1111111111111111111111111111111111',
  'BPFLoader2111111111111111111111111111111111',
  'BPFLoaderUpgradeab1e11111111111111111111111'
]);

function validProgramAddress(address) {
  try {
    return new PublicKey(address).toBase58() === address;
  } catch {
    return false;
  }
}

async function inspectOnChain(programId) {
  const response = await getProgramAccountInfo(programId);
  const account = response?.value;

  if (!account) {
    return {
      rpcStatus: 'ACCOUNT_NOT_FOUND',
      accountExists: false,
      executable: false,
      recognizedLoader: false
    };
  }

  const executable = account.executable === true;
  const recognizedLoader = BPF_LOADERS.has(account.owner);

  return {
    rpcStatus: 'CHECKED',
    accountExists: true,
    executable,
    owner: account.owner || null,
    recognizedLoader
  };
}

export async function auditDexRegistry({
  database,
  registry = DEX_REGISTRY,
  inspectProgram = inspectOnChain
} = {}) {
  if (!database?.prepare || !database?.transaction) {
    throw new Error('Valid Smart Money SQLite database required');
  }

  if (!Array.isArray(registry)) {
    throw new Error('DEX registry must be an array');
  }

  if (typeof inspectProgram !== 'function') {
    throw new Error('Program inspection function required');
  }

  const results = [];

  for (const entry of registry) {
    const addressValid = validProgramAddress(entry.programId);

    let chain = {
      rpcStatus: 'NOT_CHECKED',
      accountExists: false,
      executable: false,
      recognizedLoader: false
    };

    let error = null;

    if (addressValid) {
      try {
        chain = await inspectProgram(entry.programId);
      } catch (cause) {
        error = String(cause?.message || cause);
        chain = { ...chain, rpcStatus: 'RPC_ERROR' };
      }
    }

    const definitiveRejection =
      !addressValid ||
      chain.rpcStatus === 'ACCOUNT_NOT_FOUND' ||
      (
        chain.rpcStatus === 'CHECKED' &&
        (!chain.executable || !chain.recognizedLoader)
      );

    // On-chain account checks do not independently establish
    // protocol identity. Never activate a program automatically.
    const verificationStatus = definitiveRejection
      ? 'REJECTED'
      : 'PENDING';

    const evidence = {
      addressValid,
      rpcStatus: chain.rpcStatus,
      accountExists: chain.accountExists === true,
      executable: chain.executable === true,
      owner: chain.owner || null,
      recognizedLoader: chain.recognizedLoader === true,
      protocolIdentity: 'NOT_INDEPENDENTLY_CONFIRMED',
      sourceReference: entry.source,
      error,
      automaticActivation: false
    };

    results.push({
      programId: entry.programId,
      name: entry.name,
      status: verificationStatus,
      evidence
    });
  }

  const save = database.transaction(() => {
    const upsert = database.prepare(`
      INSERT INTO dex_programs (
        program_id,
        name,
        role,
        reference_url,
        verification_status,
        account_owner,
        executable,
        verified_at,
        evidence_json,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(program_id) DO UPDATE SET
        name = excluded.name,
        role = excluded.role,
        reference_url = excluded.reference_url,
        verification_status = excluded.verification_status,
        account_owner = excluded.account_owner,
        executable = excluded.executable,
        verified_at = NULL,
        evidence_json = excluded.evidence_json,
        updated_at = CURRENT_TIMESTAMP
    `);

    for (const result of results) {
      const entry = registry.find(
        item => item.programId === result.programId
      );

      upsert.run(
        result.programId,
        result.name,
        entry.role,
        entry.source,
        result.status,
        result.evidence.owner,
        result.evidence.executable ? 1 : 0,
        JSON.stringify(result.evidence)
      );
    }
  });

  save();

  return {
    checked: results.length,
    pending: results.filter(x => x.status === 'PENDING').length,
    rejected: results.filter(x => x.status === 'REJECTED').length,
    verified: results.filter(x => x.status === 'VERIFIED').length,
    automaticActivation: false,
    results
  };
}
