function pow10(n) {
  return 10n ** BigInt(n);
}

function parseDecimal(value) {
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    !/^\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(value)
  ) {
    throw new Error('Invalid positive decimal value');
  }

  const [mantissa, exponentText] = value.toLowerCase().split('e');
  const exponent = exponentText === undefined ? 0 : Number(exponentText);

  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new Error('Decimal exponent outside supported range');
  }

  const [whole, fraction = ''] = mantissa.split('.');
  let coefficient = BigInt(whole + fraction);
  let scale = fraction.length - exponent;

  if (scale < 0) {
    coefficient *= pow10(-scale);
    scale = 0;
  }

  if (coefficient <= 0n) {
    throw new Error('Price must be greater than zero');
  }

  return { coefficient, scale };
}

function formatRounded(numerator, denominator, outputScale) {
  const scaled = numerator * pow10(outputScale);
  let quotient = scaled / denominator;
  const remainder = scaled % denominator;

  // Round half up using integer arithmetic.
  if (remainder * 2n >= denominator) {
    quotient += 1n;
  }

  const digits = quotient.toString().padStart(outputScale + 1, '0');

  if (outputScale === 0) return digits;

  return `${digits.slice(0, -outputScale)}.${digits.slice(-outputScale)}`;
}

export function calculateRawAmountUsd({
  amountRaw,
  decimals,
  priceUsd,
  outputScale = 12
} = {}) {
  if (
    typeof amountRaw !== 'string' ||
    !/^[1-9]\d*$/.test(amountRaw) ||
    amountRaw.length > 100
  ) {
    throw new Error('Invalid positive raw token amount');
  }

  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error('Invalid token decimals');
  }

  if (!Number.isInteger(outputScale) || outputScale < 0 || outputScale > 18) {
    throw new Error('Invalid output precision');
  }

  if (typeof priceUsd !== 'string') {
    throw new Error('Price must be supplied as a decimal string');
  }

  const price = parseDecimal(priceUsd);

  const amount = BigInt(amountRaw);
  const denominator = pow10(decimals + price.scale);

  const amountUsd = formatRounded(
    amount * price.coefficient,
    denominator,
    outputScale
  );

  return {
    amountUsd,
    amountRaw,
    tokenDecimals: decimals,
    priceUsd,
    outputScale,
    arithmetic: 'BIGINT_DECIMAL_ROUND_HALF_UP'
  };
}

export function calculateWsolConsiderationUsd({
  amountRaw,
  priceUsd,
  outputScale = 12
} = {}) {
  return calculateRawAmountUsd({
    amountRaw,
    decimals: 9,
    priceUsd,
    outputScale
  });
}

export function calculateNetworkFeeUsd({
  feeLamports,
  priceUsd,
  outputScale = 12
} = {}) {
  if (
    typeof feeLamports !== 'string' ||
    !/^(0|[1-9]\d*)$/.test(feeLamports) ||
    feeLamports.length > 100
  ) {
    throw new Error('Invalid network fee lamports');
  }

  if (feeLamports === '0') {
    return {
      feeUsd: '0.' + '0'.repeat(outputScale),
      feeLamports,
      priceUsd,
      outputScale,
      arithmetic: 'BIGINT_DECIMAL_ROUND_HALF_UP'
    };
  }

  const result = calculateWsolConsiderationUsd({
    amountRaw: feeLamports,
    priceUsd,
    outputScale
  });

  return {
    feeUsd: result.amountUsd,
    feeLamports,
    priceUsd,
    outputScale,
    arithmetic: result.arithmetic
  };
}
