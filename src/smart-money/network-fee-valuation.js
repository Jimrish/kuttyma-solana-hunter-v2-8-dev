import { getHistoricalSolUsd } from './historical-price-provider.js';
import { calculateNetworkFeeUsd } from './consideration-accounting.js';

export async function valueWalletNetworkFee({
  evidence,
  transactionTimestamp,
  priceProvider = getHistoricalSolUsd,
  outputScale = 12
} = {}) {
  if (!evidence || typeof evidence !== 'object') {
    return {
      status: 'UNAVAILABLE',
      reason: 'Transaction fee evidence missing'
    };
  }

  if (evidence.walletPaidNetworkFee === false) {
    return {
      status: 'NOT_PAID_BY_WALLET',
      feeUsd: '0.000000000000',
      walletPaidNetworkFee: false,
      feePayerAddress: evidence.feePayerAddress || null
    };
  }

  if (evidence.walletPaidNetworkFee !== true) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Fee payer identity is not established'
    };
  }

  if (evidence.networkFeeEvidenceStatus !== 'AVAILABLE') {
    return {
      status: 'UNAVAILABLE',
      reason: 'Raw network fee evidence is unavailable'
    };
  }

  const feeLamports = evidence.networkFeeLamportsRaw;

  if (
    typeof feeLamports !== 'string' ||
    !/^(0|[1-9]\d*)$/.test(feeLamports) ||
    feeLamports.length > 100
  ) {
    return {
      status: 'REJECTED',
      reason: 'Invalid raw network fee amount'
    };
  }

  if (
    !Number.isSafeInteger(transactionTimestamp) ||
    transactionTimestamp <= 0
  ) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Transaction timestamp unavailable'
    };
  }

  let price;

  try {
    price = await priceProvider(transactionTimestamp);
  } catch (error) {
    return {
      status: 'UNAVAILABLE',
      reason: `Historical SOL price lookup failed: ${error.message}`
    };
  }

  if (
    price?.status !== 'VERIFIED' ||
    typeof price.priceUsd !== 'string'
  ) {
    return {
      status: 'UNAVAILABLE',
      reason: price?.reason || 'Verified historical SOL price unavailable',
      priceStatus: price?.status || 'UNAVAILABLE'
    };
  }

  try {
    const accounting = calculateNetworkFeeUsd({
      feeLamports,
      priceUsd: price.priceUsd,
      outputScale
    });

    return {
      status: 'VERIFIED',
      feeUsd: accounting.feeUsd,
      feeLamports,
      priceUsd: price.priceUsd,
      priceSource: price.source,
      priceTimestamp: price.priceTimestamp,
      requestedTimestamp: transactionTimestamp,
      priceConfidence: price.confidence,
      feePayerAddress: evidence.feePayerAddress,
      walletPaidNetworkFee: true,
      arithmetic: accounting.arithmetic
    };
  } catch (error) {
    return {
      status: 'REJECTED',
      reason: `Network fee accounting rejected: ${error.message}`
    };
  }
}
