import test from 'node:test';
import assert from 'node:assert/strict';

import {
  valueWalletNetworkFee
} from '../network-fee-valuation.js';

const timestamp = 1794231733;

const validEvidence = {
  feePayerAddress: 'WalletA',
  networkFeeLamportsRaw: '5000',
  walletPaidNetworkFee: true,
  networkFeeEvidenceStatus: 'AVAILABLE'
};

const verifiedPrice = async requestedTimestamp => ({
  status: 'VERIFIED',
  priceUsd: '86.33244611844088',
  source: 'DEFILLAMA',
  requestedTimestamp,
  priceTimestamp: requestedTimestamp - 20,
  confidence: 0.99
});

test('values wallet-paid network fee using verified historical SOL price', async () => {
  const result = await valueWalletNetworkFee({
    evidence: validEvidence,
    transactionTimestamp: timestamp,
    priceProvider: verifiedPrice
  });

  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.feeLamports, '5000');
  assert.equal(result.feeUsd, '0.000431662231');
  assert.equal(result.walletPaidNetworkFee, true);
  assert.equal(result.arithmetic, 'BIGINT_DECIMAL_ROUND_HALF_UP');
});

test('does not charge wallet when another account paid the fee', async () => {
  let priceCalls = 0;

  const result = await valueWalletNetworkFee({
    evidence: {
      ...validEvidence,
      walletPaidNetworkFee: false
    },
    transactionTimestamp: timestamp,
    priceProvider: async () => {
      priceCalls++;
      return verifiedPrice(timestamp);
    }
  });

  assert.equal(result.status, 'NOT_PAID_BY_WALLET');
  assert.equal(result.feeUsd, '0.000000000000');
  assert.equal(priceCalls, 0);
});

test('does not value fee when payer identity is unknown', async () => {
  const result = await valueWalletNetworkFee({
    evidence: {
      ...validEvidence,
      walletPaidNetworkFee: null
    },
    transactionTimestamp: timestamp,
    priceProvider: verifiedPrice
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('does not treat missing fee as zero', async () => {
  const result = await valueWalletNetworkFee({
    evidence: {
      ...validEvidence,
      networkFeeLamportsRaw: null,
      networkFeeEvidenceStatus: 'UNAVAILABLE'
    },
    transactionTimestamp: timestamp,
    priceProvider: verifiedPrice
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('does not calculate USD when historical price is unavailable', async () => {
  const result = await valueWalletNetworkFee({
    evidence: validEvidence,
    transactionTimestamp: timestamp,
    priceProvider: async () => ({
      status: 'UNAVAILABLE',
      reason: 'Historical price missing'
    })
  });

  assert.equal(result.status, 'UNAVAILABLE');
  assert.equal(result.feeUsd, undefined);
});

test('rejects invalid raw fee amount', async () => {
  const result = await valueWalletNetworkFee({
    evidence: {
      ...validEvidence,
      networkFeeLamportsRaw: '-5000'
    },
    transactionTimestamp: timestamp,
    priceProvider: verifiedPrice
  });

  assert.equal(result.status, 'REJECTED');
});

test('rejects missing transaction timestamp', async () => {
  const result = await valueWalletNetworkFee({
    evidence: validEvidence,
    transactionTimestamp: null,
    priceProvider: verifiedPrice
  });

  assert.equal(result.status, 'UNAVAILABLE');
});

test('handles historical price provider errors safely', async () => {
  const result = await valueWalletNetworkFee({
    evidence: validEvidence,
    transactionTimestamp: timestamp,
    priceProvider: async () => {
      throw new Error('Network timeout');
    }
  });

  assert.equal(result.status, 'UNAVAILABLE');
});
