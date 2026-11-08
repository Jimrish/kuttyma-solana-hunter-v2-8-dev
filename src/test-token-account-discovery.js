import assert from 'node:assert/strict';
import {
  TOKEN_PROGRAMS,
  validateTokenAccountRecords
} from './token-account-discovery.js';

const owner = '11111111111111111111111111111111';
const mint = 'So11111111111111111111111111111111111111112';
const accountAddress = 'Vote111111111111111111111111111111111111111';

function record(pubkey = accountAddress, authority = owner) {
  return {
    pubkey,
    account: {
      owner: TOKEN_PROGRAMS.SPL_TOKEN,
      data: {
        parsed: {
          type: 'account',
          info: {
            mint,
            owner: authority,
            tokenAmount: {
              amount: '1000',
              decimals: 9,
              uiAmountString: '0.000001'
            },
            state: 'initialized'
          }
        }
      }
    }
  };
}

const valid = validateTokenAccountRecords(
  [record()],
  owner,
  TOKEN_PROGRAMS.SPL_TOKEN
);

assert.equal(valid.length, 1);
assert.equal(valid[0].rawAmount, '1000');
console.log('PASS: Valid token account accepted');

assert.throws(
  () => validateTokenAccountRecords(
    [record(accountAddress, mint)],
    owner,
    TOKEN_PROGRAMS.SPL_TOKEN
  ),
  /mismatched/
);
console.log('PASS: Wrong token authority rejected');

assert.throws(
  () => validateTokenAccountRecords(
    [record(), record()],
    owner,
    TOKEN_PROGRAMS.SPL_TOKEN
  ),
  /Duplicate/
);
console.log('PASS: Duplicate account rejected');

assert.throws(
  () => validateTokenAccountRecords(
    [record(), record('SysvarRent111111111111111111111111111111111')],
    owner,
    TOKEN_PROGRAMS.SPL_TOKEN,
    1
  ),
  /limit exceeded/
);
console.log('PASS: Account limit enforced');

assert.throws(
  () => validateTokenAccountRecords(
    [{ pubkey: accountAddress }],
    owner,
    TOKEN_PROGRAMS.SPL_TOKEN
  ),
  /mismatched/
);
console.log('PASS: Malformed account rejected');

console.log('Historical verification: NOT CERTIFIED');
console.log('\\nAll token-account validation tests passed.');
