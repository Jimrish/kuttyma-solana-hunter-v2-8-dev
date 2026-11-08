import {
  validateWalletAddress,
  getTokenAccountsByOwner
} from './helius-provider.js';

export const TOKEN_PROGRAMS = Object.freeze({
  SPL_TOKEN: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  TOKEN_2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
});

export const MAX_TOKEN_ACCOUNTS = 5000;

export function validateTokenAccountRecords(
  records,
  requestedOwner,
  programId,
  maxAccounts = MAX_TOKEN_ACCOUNTS
) {
  if (!validateWalletAddress(requestedOwner)) {
    throw new Error('Invalid requested wallet address');
  }

  if (!Object.values(TOKEN_PROGRAMS).includes(programId)) {
    throw new Error('Unsupported token program');
  }

  if (!Array.isArray(records)) {
    throw new Error('Token account records must be an array');
  }

  if (!Number.isInteger(maxAccounts) || maxAccounts < 1) {
    throw new Error('Invalid account safety limit');
  }

  if (records.length > maxAccounts) {
    throw new Error(`Token account limit exceeded: ${records.length}`);
  }

  const seen = new Set();
  const accounts = [];

  for (const item of records) {
    const parsed = item?.account?.data?.parsed;
    const info = parsed?.info;
    const amount = info?.tokenAmount;

    if (
      !item?.pubkey ||
      !validateWalletAddress(item.pubkey) ||
      item.account?.owner !== programId ||
      parsed?.type !== 'account' ||
      !validateWalletAddress(info?.mint) ||
      info?.owner !== requestedOwner ||
      !amount ||
      !/^[0-9]+$/.test(String(amount.amount)) ||
      !Number.isInteger(Number(amount.decimals)) ||
      Number(amount.decimals) < 0
    ) {
      throw new Error('Invalid or mismatched token account record');
    }

    if (seen.has(item.pubkey)) {
      throw new Error('Duplicate token account address');
    }

    seen.add(item.pubkey);

    accounts.push({
      accountAddress: item.pubkey,
      mintAddress: info.mint,
      ownerAddress: info.owner,
      programId,
      rawAmount: String(amount.amount),
      uiAmount: amount.uiAmountString ?? '0',
      decimals: Number(amount.decimals),
      state: info.state ?? null
    });
  }

  return accounts;
}

export async function discoverTokenAccounts(
  owner,
  { maxAccounts = MAX_TOKEN_ACCOUNTS } = {}
) {
  if (!validateWalletAddress(owner)) {
    throw new Error('Invalid wallet address');
  }

  const results = [];

  for (const [programType, programId] of Object.entries(TOKEN_PROGRAMS)) {
    const response = await getTokenAccountsByOwner(owner, programId);
    const records = response?.value;

    const accounts = validateTokenAccountRecords(
      records,
      owner,
      programId,
      maxAccounts - results.length
    );

    results.push(...accounts.map(account => ({
      ...account,
      programType
    })));

    if (results.length > maxAccounts) {
      throw new Error('Combined token account limit exceeded');
    }
  }

  return {
    owner,
    accountCount: results.length,
    accounts: results,
    source: 'Helius finalized JSON-parsed RPC',
    historicalCoverageVerified: false
  };
}
