import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspectJupiterV6Swap } from './jupiter-v6-decoder.js';

const fixture = JSON.parse(
  fs.readFileSync(
    new URL('../data/jupiter-real-balance-fixture.json', import.meta.url),
    'utf8'
  )
);

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';

const result = inspectJupiterV6Swap(fixture, wallet);

console.log('Current decoder result:', {
  status: result.status,
  candidate: result.candidate,
  verifiedTrade: result.verifiedTrade
});

// This transaction has a wallet-authorized 5 USDC input
// and 0.055399083 WSOL output through a temporary WSOL account.
assert.equal(result.candidate, true);
assert.equal(result.verifiedTrade, false);

assert.equal(result.status, 'JUPITER_SWAP_CANDIDATE');

assert.equal(result.spentTokens.length, 1);
assert.equal(result.spentTokens[0].mint,
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
assert.equal(result.spentTokens[0].changeRaw, '-5000000');

assert.equal(result.receivedTokens.length, 1);
assert.equal(result.receivedTokens[0].mint,
  'So11111111111111111111111111111111111111112');
assert.equal(result.receivedTokens[0].changeRaw, '55399083');

assert.ok(result.wsolLifecycle);
assert.equal(result.wsolLifecycle.account,
  'Bb2EEQgtkk5D51viSqjsD3e5nhkwVPzfwLnxDPP4sWdx');
assert.equal(result.wsolLifecycle.owner, wallet);
assert.equal(result.wsolLifecycle.routeInstructionIndex, 3);

assert.equal(result.wsolLifecycle.inputTransfer.amountRaw, '5000000');
assert.equal(result.wsolLifecycle.outputTransfer.amountRaw, '55399083');
assert.equal(result.wsolLifecycle.closeAccount.destination, wallet);

console.log('PASS: Temporary WSOL lifecycle reconstructed');
console.log('PASS: Input and output amounts correctly attributed');
console.log('PASS: Trade remains unverified');

// Negative regression tests: corrupted evidence must not create a candidate.
function rejectedMutation(name, mutate) {
  const tx = structuredClone(fixture);
  mutate(tx);

  const result = inspectJupiterV6Swap(tx, wallet);

  assert.equal(result.candidate, false, `${name}: candidate rejected`);
  assert.equal(result.verifiedTrade, false);
  console.log(`PASS: ${name}`);
}

function innerGroup(tx, index) {
  const group = tx.meta.innerInstructions.find(g => g.index === index);
  assert.ok(group, `Missing inner instruction group ${index}`);
  return group;
}

const tempAccount = 'Bb2EEQgtkk5D51viSqjsD3e5nhkwVPzfwLnxDPP4sWdx';

rejectedMutation('Wrong WSOL source mint', tx => {
  for (const records of [
    tx.meta.preTokenBalances,
    tx.meta.postTokenBalances
  ]) {
    records.find(x => x.accountIndex === 10).mint =
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  }
});

rejectedMutation('WSOL source balance mismatch', tx => {
  const item = tx.meta.postTokenBalances.find(x => x.accountIndex === 10);
  item.uiTokenAmount.amount =
    (BigInt(item.uiTokenAmount.amount) - 1n).toString();
});

rejectedMutation('Wrong temporary account owner', tx => {
  const init = innerGroup(tx, 2).instructions.find(
    ix => ix.parsed?.type === 'initializeAccount3'
  );
  init.parsed.info.owner =
    'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
});

rejectedMutation('Initialization in wrong parent', tx => {
  const setup = innerGroup(tx, 2);
  const route = innerGroup(tx, 3);
  const index = setup.instructions.findIndex(
    ix => ix.parsed?.type === 'initializeAccount3'
  );
  assert.notEqual(index, -1);
  route.instructions.push(setup.instructions.splice(index, 1)[0]);
});

rejectedMutation('Wrong wallet input authority', tx => {
  const route = innerGroup(tx, 3);
  const input = route.instructions.find(ix =>
    ix.parsed?.type === 'transfer' &&
    ix.parsed.info?.source ===
      '3hZjWjVRKndqfKrVWuBJUzjJffTvJAjAhdZpQsRipxSG'
  );
  assert.ok(input);
  input.parsed.info.authority =
    'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
});

rejectedMutation('WSOL output outside route parent', tx => {
  const route = innerGroup(tx, 3);
  const setup = innerGroup(tx, 2);
  const index = route.instructions.findIndex(ix =>
    ix.parsed?.type === 'transfer' &&
    ix.parsed.info?.destination === tempAccount
  );
  assert.notEqual(index, -1);
  setup.instructions.push(route.instructions.splice(index, 1)[0]);
});

console.log('All WSOL negative regression tests passed.');
