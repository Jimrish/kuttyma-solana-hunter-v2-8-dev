import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateRawAmountUsd,
  calculateWsolConsiderationUsd,
  calculateNetworkFeeUsd
} from '../consideration-accounting.js';

test('calculates exact one-SOL consideration', () => {
  const result = calculateWsolConsiderationUsd({
    amountRaw: '1000000000',
    priceUsd: '86.332446'
  });

  assert.equal(result.amountUsd, '86.332446000000');
});

test('calculates fractional WSOL consideration', () => {
  const result = calculateWsolConsiderationUsd({
    amountRaw: '1234567890',
    priceUsd: '2'
  });

  assert.equal(result.amountUsd, '2.469135780000');
});

test('calculates actual candidate consideration without Number arithmetic', () => {
  const result = calculateWsolConsiderationUsd({
    amountRaw: '1632683183',
    priceUsd: '86.33244611844088'
  });

  assert.equal(result.amountRaw, '1632683183');
  assert.equal(result.amountUsd, '140.953532924832');
  assert.equal(result.arithmetic, 'BIGINT_DECIMAL_ROUND_HALF_UP');
});

test('calculates network fee separately', () => {
  const result = calculateNetworkFeeUsd({
    feeLamports: '5000',
    priceUsd: '86.33244611844088'
  });

  assert.equal(result.feeUsd, '0.000431662231');
});

test('supports zero network fee', () => {
  const result = calculateNetworkFeeUsd({
    feeLamports: '0',
    priceUsd: '86.33'
  });

  assert.equal(result.feeUsd, '0.000000000000');
});

test('supports scientific notation in historical prices', () => {
  const result = calculateRawAmountUsd({
    amountRaw: '1000000000',
    decimals: 9,
    priceUsd: '2.5e1'
  });

  assert.equal(result.amountUsd, '25.000000000000');
});

test('rejects invalid raw amounts', () => {
  assert.throws(
    () => calculateWsolConsiderationUsd({
      amountRaw: '-100',
      priceUsd: '2'
    }),
    /raw token amount/
  );
});

test('rejects floating point price inputs', () => {
  assert.throws(
    () => calculateWsolConsiderationUsd({
      amountRaw: '1000000000',
      priceUsd: 2.5
    }),
    /decimal string/
  );
});

test('rejects invalid decimals', () => {
  assert.throws(
    () => calculateRawAmountUsd({
      amountRaw: '100',
      decimals: -1,
      priceUsd: '2'
    }),
    /decimals/
  );
});

test('rejects invalid network fees', () => {
  assert.throws(
    () => calculateNetworkFeeUsd({
      feeLamports: '-5000',
      priceUsd: '2'
    }),
    /network fee/
  );
});
