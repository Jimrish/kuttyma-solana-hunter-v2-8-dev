import assert from 'node:assert/strict';
import fs from 'node:fs';

const f = JSON.parse(
  fs.readFileSync('data/jupiter-real-balance-fixture.json', 'utf8')
);

const wallet = '58wfUMTW2kJY6KtZnnjySmyJVVVyguXg51NAsXGxNHCL';
const otherWallet = 'GMCJvYGf5Ex2ARiMquaBDqU6iKM8uiEQkB8jCnoNfHpC';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wsol = 'So11111111111111111111111111111111111111112';

const keys = f.transaction.message.accountKeys;
const pre = f.meta.preTokenBalances;
const post = f.meta.postTokenBalances;

assert.equal(f.meta.err, null);
assert.equal(f.version, 0);
assert.equal(keys[0].pubkey, wallet);

function keyAt(index) {
  assert.ok(Number.isInteger(index));
  assert.ok(index >= 0 && index < keys.length);
  return keys[index].pubkey;
}

function rawBalance(records, owner, mint) {
  return records
    .filter(item => item.owner === owner && item.mint === mint)
    .reduce((sum, item) => sum + BigInt(item.uiTokenAmount.amount), 0n);
}

const walletUsdcBefore = rawBalance(pre, wallet, usdc);
const walletUsdcAfter = rawBalance(post, wallet, usdc);

assert.equal(walletUsdcBefore, 15526294n);
assert.equal(walletUsdcAfter, 10526294n);
assert.equal(walletUsdcBefore - walletUsdcAfter, 5000000n);

for (const item of [...pre, ...post]) {
  assert.equal(typeof item.accountIndex, 'number');
  assert.equal(typeof keyAt(item.accountIndex), 'string');
  assert.match(item.uiTokenAmount.amount, /^\d+$/);
}

assert.ok(pre.filter(x => x.owner === otherWallet).length > 0);
assert.ok(post.filter(x => x.owner === otherWallet).length > 0);

assert.equal(rawBalance(pre, otherWallet, wsol), 4347324256721n);
assert.equal(rawBalance(post, otherWallet, wsol), 4347268857638n);

assert.equal(rawBalance(pre, otherWallet, usdc), 430449930047n);
assert.equal(rawBalance(post, otherWallet, usdc), 430454930047n);

const tokenTransfer = f.meta.innerInstructions
  .flatMap(group => group.instructions)
  .find(ix =>
    ix.parsed?.type === 'transfer' &&
    ix.parsed?.info?.authority === wallet &&
    ix.parsed?.info?.amount === '5000000'
  );

assert.ok(tokenTransfer, 'Wallet-authorized 5 USDC transfer not found');

const wsolTransfer = f.meta.innerInstructions
  .flatMap(group => group.instructions)
  .find(ix =>
    ix.parsed?.type === 'transfer' &&
    ix.parsed?.info?.amount === '55399083'
  );

assert.ok(wsolTransfer, 'Expected WSOL transfer not found');

const closeAccount = f.transaction.message.instructions.find(ix =>
  ix.parsed?.type === 'closeAccount' &&
  ix.parsed?.info?.owner === wallet
);

assert.ok(closeAccount, 'Temporary WSOL close-account instruction not found');

console.log('PASS: Real version-0 transaction fixture loaded');
console.log('PASS: Token balance account indexes are valid');
console.log('PASS: Wallet USDC movement equals exactly 5 USDC');
console.log('PASS: Other wallet balances remain separately attributed');
console.log('PASS: Raw amounts use exact BigInt accounting');
console.log('PASS: Wallet-authorized USDC transfer found');
console.log('PASS: WSOL transfer and account closure found');
console.log('PASS: No synthetic balance records used');
console.log('PASS: This fixture does not certify a general swap decoder');

console.log('\nReal balance fixture regression passed.');
