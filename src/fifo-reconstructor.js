/**
 * FIFO wallet trade reconstruction.
 *
 * Input events must already have independently verified swap
 * instructions, wallet balance movements and historical USD prices.
 *
 * pnlUsd is NET of both buy-side and sell-side fees.
 */

const round = (n, digits = 8) =>
  Number(n.toFixed(digits));

function validateEvent(event) {
  if (!event || typeof event !== 'object') {
    return 'Invalid event';
  }

  if (!event.signature) return 'Missing transaction signature';
  if (!event.tokenAddress) return 'Missing token address';

  if (!['BUY', 'SELL'].includes(event.side)) {
    return 'Unsupported trade side';
  }

  if (!(Number(event.quantity) > 0)) {
    return 'Invalid token quantity';
  }

  if (!(Number(event.priceUsd) > 0)) {
    return 'Missing or invalid historical USD price';
  }

  if (!Number.isFinite(Number(event.feeUsd)) || Number(event.feeUsd) < 0) {
    return 'Invalid USD fee';
  }

  if (!event.priceSource) return 'Missing historical price source';

  if (!event.timestamp || !Number.isFinite(Date.parse(event.timestamp))) {
    return 'Invalid transaction timestamp';
  }

  const v = event.verification || {};

  if (
    v.transactionSucceeded !== true ||
    v.dexInstructionVerified !== true ||
    v.walletBalanceVerified !== true
  ) {
    return 'Swap verification incomplete';
  }

  return null;
}

export function reconstructFifoTrades(
  events,
  { historyComplete = false } = {}
) {
  if (!Array.isArray(events)) {
    throw new Error('Events must be an array');
  }

  const inventory = new Map();
  const closedTrades = [];
  const rejectedEvents = [];
  const seenSignatures = new Set();

  const ordered = [...events].sort(
    (a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0)
  );

  for (const event of ordered) {
    const reason = validateEvent(event);

    if (reason) {
      rejectedEvents.push({
        signature: event?.signature || null,
        reason
      });
      continue;
    }

    const uniqueKey = `${event.signature}:${event.tokenAddress}`;

    if (seenSignatures.has(uniqueKey)) {
      rejectedEvents.push({
        signature: event.signature,
        reason: 'Duplicate transaction/token event'
      });
      continue;
    }

    seenSignatures.add(uniqueKey);

    const quantity = Number(event.quantity);
    const priceUsd = Number(event.priceUsd);
    const feeUsd = Number(event.feeUsd);
    const notionalUsd = quantity * priceUsd;

    if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) {
      rejectedEvents.push({
        signature: event.signature,
        reason: 'Invalid USD transaction value'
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
        unitCostUsd: (notionalUsd + feeUsd) / quantity,
        unitBuyFeeUsd: feeUsd / quantity,
        openedAt: event.timestamp,
        priceSource: event.priceSource
      });

      continue;
    }

    const available = lots.reduce(
      (sum, lot) => sum + lot.quantityRemaining,
      0
    );

    // Reject the whole sale rather than inventing a cost basis.
    if (available + 1e-12 < quantity) {
      rejectedEvents.push({
        signature: event.signature,
        reason: 'Insufficient verified FIFO inventory; earlier purchase history may be missing'
      });
      continue;
    }

    let remaining = quantity;
    let acquisitionCostUsd = 0;
    let allocatedBuyFeesUsd = 0;
    let openedAt = null;
    const priceSources = new Set();

    while (remaining > 1e-12) {
      const lot = lots[0];

      if (!lot) break;

      const consumed = Math.min(
        remaining,
        lot.quantityRemaining
      );

      acquisitionCostUsd += consumed * lot.unitCostUsd;
      allocatedBuyFeesUsd += consumed * lot.unitBuyFeeUsd;

      if (!openedAt) openedAt = lot.openedAt;
      priceSources.add(lot.priceSource);

      lot.quantityRemaining -= consumed;
      remaining -= consumed;

      if (lot.quantityRemaining <= 1e-12) {
        lots.shift();
      }
    }

    const sellFeeUsd = feeUsd;
    const netProceedsUsd = notionalUsd - sellFeeUsd;
    const pnlUsd = netProceedsUsd - acquisitionCostUsd;
    const totalFeesUsd = allocatedBuyFeesUsd + sellFeeUsd;

    closedTrades.push({
      id: `${event.signature}:${event.tokenAddress}`,
      signature: event.signature,
      tokenAddress: event.tokenAddress,
      side: 'CLOSED',
      quantity: round(quantity),
      entryPrice: round(acquisitionCostUsd / quantity),
      exitPrice: round(priceUsd),
      costBasisUsd: round(acquisitionCostUsd),
      proceedsUsd: round(netProceedsUsd),
      pnlUsd: round(pnlUsd),
      feesUsd: round(totalFeesUsd),
      openedAt,
      closedAt: event.timestamp,
      priceSources: [...priceSources, event.priceSource],
      priceSource: [...priceSources, event.priceSource].join(','),
      verified: true,
      costBasisComplete: true
    });
  }

  const openPositions = [];

  for (const [tokenAddress, lots] of inventory.entries()) {
    for (const lot of lots) {
      if (lot.quantityRemaining > 1e-12) {
        openPositions.push({
          tokenAddress,
          quantity: round(lot.quantityRemaining),
          unitCostUsd: round(lot.unitCostUsd),
          openedAt: lot.openedAt
        });
      }
    }
  }

  // FIFO reconstruction alone cannot prove complete wallet history.
  // A separate history-coverage auditor must certify it.
  const historyVerified = false;

  return {
    historyVerified,
    historyCompleteClaimed: historyComplete === true,
    historyVerificationStatus: 'PENDING_COVERAGE_AUDIT',
    totalEvents: events.length,
    closedTrades: closedTrades.length,
    rejectedCount: rejectedEvents.length,
    netPnlUsd: round(
      closedTrades.reduce((sum, trade) => sum + trade.pnlUsd, 0), 4
    ),
    totalFeesUsd: round(
      closedTrades.reduce((sum, trade) => sum + trade.feesUsd, 0), 4
    ),
    trades: closedTrades,
    openPositions,
    rejectedEvents
  };
}
