import {
  isCanonicalEventOrder,
  compareCanonicalEventOrder
} from './canonical-event-order.js';

const USD_SCALE = 12;
const USD_FACTOR = 10n ** 12n;

function parseUsd(value) {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d*)(?:\.\d{1,12})?$/.test(value)
  ) {
    throw new Error('Invalid USD decimal; maximum 12 decimal places');
  }

  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * USD_FACTOR +
    BigInt((fraction + '0'.repeat(USD_SCALE)).slice(0, USD_SCALE));
}

function formatUsd(value) {
  const whole = value / USD_FACTOR;
  const fraction = (value % USD_FACTOR).toString().padStart(USD_SCALE, '0');
  return `${whole}.${fraction}`;
}

function allocateAtoms(totalAtoms, consumed, available) {
  if (consumed === available) return totalAtoms;

  return (
    totalAtoms * consumed + available / 2n
  ) / available;
}

function validateEvent(event) {
  if (!event || typeof event !== 'object') return 'Invalid event';
  if (typeof event.eventId !== 'string' || !event.eventId) return 'Missing unique eventId';
  if (typeof event.signature !== 'string' || !event.signature) return 'Missing signature';
  if (typeof event.tokenAddress !== 'string' || !event.tokenAddress) return 'Missing token address';

  if (!['BUY', 'SELL'].includes(event.side)) return 'Invalid trade side';

  if (
    typeof event.quantityRaw !== 'string' ||
    !/^[1-9]\d*$/.test(event.quantityRaw) ||
    event.quantityRaw.length > 100
  ) {
    return 'Invalid raw token quantity';
  }

  if (
    !Number.isInteger(event.tokenDecimals) ||
    event.tokenDecimals < 0 ||
    event.tokenDecimals > 255
  ) {
    return 'Invalid token decimals';
  }

  if (!isCanonicalEventOrder(event.canonicalOrder)) {
    return 'Missing or invalid canonical event ordering evidence';
  }

  if (!event.timestamp || !Number.isFinite(Date.parse(event.timestamp))) {
    return 'Invalid transaction timestamp';
  }

  if (typeof event.priceSource !== 'string' || !event.priceSource) {
    return 'Missing historical price source';
  }

  try {
    parseUsd(event.considerationUsd);
    parseUsd(event.feeUsd);
  } catch (error) {
    return error.message;
  }

  const v = event.verification || {};

  if (
    v.transactionSucceeded !== true ||
    v.dexInstructionVerified !== true ||
    v.walletBalanceVerified !== true ||
    v.historicalPriceVerified !== true ||
    v.feeEvidenceVerified !== true
  ) {
    return 'Independent transaction, movement, price or fee verification incomplete';
  }

  return null;
}

export function reconstructExactFifoTrades(
  events,
  { historyComplete = false } = {}
) {
  if (!Array.isArray(events)) {
    throw new Error('Events must be an array');
  }

  const inventory = new Map();
  const closedTrades = [];
  const rejectedEvents = [];
  const seenEventIds = new Set();
  const mintDecimals = new Map();

  // Reject every event sharing a canonical position. Never let input
  // order or timestamps decide which conflicting event is processed.
  const canonicalCounts = new Map();

  for (const event of events) {
    if (!isCanonicalEventOrder(event?.canonicalOrder)) continue;

    const order = event.canonicalOrder;
    const key = [
      order.slot,
      order.transactionIndex,
      order.instructionIndex,
      order.eventIndex
    ].join(':');

    canonicalCounts.set(key, (canonicalCounts.get(key) || 0) + 1);
  }

  const duplicateCanonicalPositions = new Set(
    [...canonicalCounts.entries()]
      .filter(([, count]) => count > 1)
      .map(([key]) => key)
  );

  const ordered = [...events].sort((a, b) => {
    const aValid = isCanonicalEventOrder(a?.canonicalOrder);
    const bValid = isCanonicalEventOrder(b?.canonicalOrder);

    if (aValid && bValid) {
      return compareCanonicalEventOrder(
        a.canonicalOrder,
        b.canonicalOrder
      );
    }

    if (aValid) return -1;
    if (bValid) return 1;
    return 0;
  });

  for (const event of ordered) {
    const order = event?.canonicalOrder;

    if (isCanonicalEventOrder(order)) {
      const key = [
        order.slot,
        order.transactionIndex,
        order.instructionIndex,
        order.eventIndex
      ].join(':');

      if (duplicateCanonicalPositions.has(key)) {
        rejectedEvents.push({
          eventId: event?.eventId || null,
          signature: event?.signature || null,
          reason: 'Duplicate canonical event position'
        });
        continue;
      }
    }

    const reason = validateEvent(event);

    if (reason) {
      rejectedEvents.push({
        eventId: event?.eventId || null,
        signature: event?.signature || null,
        reason
      });
      continue;
    }

    if (seenEventIds.has(event.eventId)) {
      rejectedEvents.push({
        eventId: event.eventId,
        signature: event.signature,
        reason: 'Duplicate event ID'
      });
      continue;
    }

    seenEventIds.add(event.eventId);

    const previousDecimals = mintDecimals.get(event.tokenAddress);

    if (
      previousDecimals !== undefined &&
      previousDecimals !== event.tokenDecimals
    ) {
      rejectedEvents.push({
        eventId: event.eventId,
        signature: event.signature,
        reason: 'Token decimal mismatch for mint'
      });
      continue;
    }

    mintDecimals.set(event.tokenAddress, event.tokenDecimals);

    const quantity = BigInt(event.quantityRaw);
    const consideration = parseUsd(event.considerationUsd);
    const fee = parseUsd(event.feeUsd);

    if (consideration <= 0n) {
      rejectedEvents.push({
        eventId: event.eventId,
        signature: event.signature,
        reason: 'Consideration must be positive'
      });
      continue;
    }

    if (!inventory.has(event.tokenAddress)) {
      inventory.set(event.tokenAddress, []);
    }

    const lots = inventory.get(event.tokenAddress);

    if (event.side === 'BUY') {
      lots.push({
        quantityRemaining: quantity,
        costRemainingAtoms: consideration + fee,
        buyFeeRemainingAtoms: fee,
        openedAt: event.timestamp,
        signature: event.signature,
        priceSource: event.priceSource
      });

      continue;
    }

    if (fee > consideration) {
      rejectedEvents.push({
        eventId: event.eventId,
        signature: event.signature,
        reason: 'Sell fee exceeds gross consideration'
      });
      continue;
    }

    const available = lots.reduce(
      (sum, lot) => sum + lot.quantityRemaining,
      0n
    );

    // Never consume partial inventory for an unfulfillable sale.
    if (available < quantity) {
      rejectedEvents.push({
        eventId: event.eventId,
        signature: event.signature,
        reason: 'Insufficient verified FIFO inventory; purchase history may be missing'
      });
      continue;
    }

    let remaining = quantity;
    let costBasisAtoms = 0n;
    let allocatedBuyFeesAtoms = 0n;
    let openedAt = null;

    const entrySignatures = [];
    const priceSources = new Set();

    while (remaining > 0n) {
      const lot = lots[0];
      const lotAvailable = lot.quantityRemaining;
      const consumed = remaining < lotAvailable ? remaining : lotAvailable;

      const allocatedCost = allocateAtoms(
        lot.costRemainingAtoms,
        consumed,
        lotAvailable
      );

      const allocatedBuyFee = allocateAtoms(
        lot.buyFeeRemainingAtoms,
        consumed,
        lotAvailable
      );

      costBasisAtoms += allocatedCost;
      allocatedBuyFeesAtoms += allocatedBuyFee;

      lot.quantityRemaining -= consumed;
      lot.costRemainingAtoms -= allocatedCost;
      lot.buyFeeRemainingAtoms -= allocatedBuyFee;
      remaining -= consumed;

      if (!openedAt) openedAt = lot.openedAt;

      if (!entrySignatures.includes(lot.signature)) {
        entrySignatures.push(lot.signature);
      }

      priceSources.add(lot.priceSource);

      if (lot.quantityRemaining === 0n) {
        lots.shift();
      }
    }

    const netProceedsAtoms = consideration - fee;
    const pnlAtoms = netProceedsAtoms - costBasisAtoms;
    const totalFeesAtoms = allocatedBuyFeesAtoms + fee;

    closedTrades.push({
      eventId: event.eventId,
      signature: event.signature,
      tokenAddress: event.tokenAddress,
      side: 'CLOSED',
      quantityRaw: quantity.toString(),
      tokenDecimals: event.tokenDecimals,
      costBasisUsd: formatUsd(costBasisAtoms),
      grossProceedsUsd: formatUsd(consideration),
      proceedsUsd: formatUsd(netProceedsAtoms),
      allocatedBuyFeesUsd: formatUsd(allocatedBuyFeesAtoms),
      sellFeesUsd: formatUsd(fee),
      feesUsd: formatUsd(totalFeesAtoms),
      pnlUsd: formatUsd(pnlAtoms),
      openedAt,
      closedAt: event.timestamp,
      entrySignatures,
      priceSources: [...priceSources, event.priceSource],
      verificationStatus: 'PENDING_COVERAGE_AUDIT',
      verified: false
    });
  }

  const openPositions = [];

  for (const [tokenAddress, lots] of inventory.entries()) {
    for (const lot of lots) {
      if (lot.quantityRemaining > 0n) {
        openPositions.push({
          tokenAddress,
          quantityRaw: lot.quantityRemaining.toString(),
          tokenDecimals: mintDecimals.get(tokenAddress),
          remainingCostBasisUsd: formatUsd(lot.costRemainingAtoms),
          openedAt: lot.openedAt,
          entrySignature: lot.signature
        });
      }
    }
  }

  const netPnlAtoms = closedTrades.reduce(
    (sum, trade) => sum + parseUsd(trade.pnlUsd),
    0n
  );

  const totalFeesAtoms = closedTrades.reduce(
    (sum, trade) => sum + parseUsd(trade.feesUsd),
    0n
  );

  return {
    arithmetic: 'BIGINT_FIXED_12',
    historyVerified: false,
    historyCompleteClaimed: historyComplete === true,
    historyVerificationStatus: 'PENDING_COVERAGE_AUDIT',
    totalEvents: events.length,
    closedTrades: closedTrades.length,
    rejectedCount: rejectedEvents.length,
    netPnlUsd: formatUsd(netPnlAtoms),
    totalFeesUsd: formatUsd(totalFeesAtoms),
    trades: closedTrades,
    openPositions,
    rejectedEvents
  };
}
