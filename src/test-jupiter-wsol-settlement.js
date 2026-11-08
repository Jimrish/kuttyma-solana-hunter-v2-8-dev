import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspectJupiterV6Swap } from './jupiter-v6-decoder.js';

const wallet = 'J5bysdBqsTnKnqDDiru3uh3jHY8zG9PWnVo4NWbXqwcN';

const cases = [
  {
    file: '../data/fixtures/jupiter-wsol-sale-1.json',
    gross: '83377620',
    outgoing: '708709',
    net: '82668911',
    walletDelta: '82563911'
  },
  {
    file: '../data/fixtures/jupiter-wsol-sale-2.json',
    gross: '122166515',
    outgoing: '1038415',
    net: '121128100',
    walletDelta: '121023100'
  }
];

function load(file) {
  return JSON.parse(
    fs.readFileSync(new URL(file, import.meta.url), 'utf8')
  );
}

for (const item of cases) {
  const tx = load(item.file);
  const result = inspectJupiterV6Swap(tx, wallet);
  const settlement = result.wsolLifecycle?.wsolSettlement;

  assert.equal(result.candidate, true);
  assert.equal(result.verifiedTrade, false);
  assert.ok(settlement);

  assert.equal(settlement.grossOutputRaw, item.gross);
  assert.equal(settlement.outgoingTransfersRaw, item.outgoing);
  assert.equal(settlement.netProceedsRaw, item.net);
  assert.equal(settlement.walletLamportDelta, item.walletDelta);
  assert.equal(settlement.networkFeeLamports, '105000');
  assert.equal(settlement.reconciled, true);

  console.log(`PASS: Real sale settlement ${item.net}`);
}

// Incorrect wallet SOL balance must fail reconciliation.
{
  const tx = load(cases[0].file);
  tx.meta.postBalances[0] += 1;

  const result = inspectJupiterV6Swap(tx, wallet);

  assert.equal(result.wsolLifecycle.wsolSettlement.reconciled, false);
  assert.equal(result.verifiedTrade, false);
  console.log('PASS: Incorrect wallet balance rejected');
}

// Missing network fee must fail reconciliation.
{
  const tx = load(cases[0].file);
  delete tx.meta.fee;

  const result = inspectJupiterV6Swap(tx, wallet);

  assert.equal(result.wsolLifecycle.wsolSettlement.reconciled, false);
  assert.equal(result.wsolLifecycle.wsolSettlement.networkFeeLamports, null);
  console.log('PASS: Missing network fee rejected');
}

// Missing wallet balance metadata must fail reconciliation.
{
  const tx = load(cases[0].file);
  delete tx.meta.postBalances;

  const result = inspectJupiterV6Swap(tx, wallet);

  assert.equal(result.wsolLifecycle.wsolSettlement.reconciled, false);
  console.log('PASS: Missing balance metadata rejected');
}

// An outgoing transfer with a different authority must not be counted.
{
  const tx = load(cases[0].file);
  const lifecycle = inspectJupiterV6Swap(tx, wallet).wsolLifecycle;

  const group = tx.meta.innerInstructions.find(
    item => item.index === lifecycle.routeInstructionIndex
  );

  const outgoing = group.instructions.find(
    ix => ix.parsed?.type === 'transfer' &&
      ix.parsed.info?.source === lifecycle.account &&
      ix.parsed.info?.authority === wallet
  );

  assert.ok(outgoing);
  outgoing.parsed.info.authority =
    'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';

  const result = inspectJupiterV6Swap(tx, wallet);

  assert.equal(
    result.wsolLifecycle.wsolSettlement.outgoingTransfersRaw,
    '0'
  );
  assert.equal(result.wsolLifecycle.wsolSettlement.reconciled, false);
  console.log('PASS: Wrong transfer authority rejected');
}

console.log('All Jupiter WSOL settlement regression tests passed.');
