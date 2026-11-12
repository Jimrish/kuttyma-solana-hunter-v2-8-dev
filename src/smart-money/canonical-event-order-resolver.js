import {
  findTransactionIndexInBlock,
  buildCanonicalEventOrder
} from './canonical-event-order.js';

export async function resolveCanonicalEventOrder({
  slot,
  signature,
  instructionIndex,
  getBlock
}) {
  if (!Number.isSafeInteger(slot) || slot < 0) {
    return { status: 'REJECTED', reason: 'Invalid Solana slot' };
  }

  if (typeof signature !== 'string' || !signature.trim()) {
    return { status: 'REJECTED', reason: 'Invalid transaction signature' };
  }

  if (!Number.isSafeInteger(instructionIndex) || instructionIndex < 0) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Top-level instruction index unavailable'
    };
  }

  if (typeof getBlock !== 'function') {
    return { status: 'UNAVAILABLE', reason: 'Finalized block provider unavailable' };
  }

  let block;

  try {
    block = await getBlock(slot);
  } catch (error) {
    return {
      status: 'UNAVAILABLE',
      reason: `Finalized block retrieval failed: ${error.message}`
    };
  }

  const located = findTransactionIndexInBlock(block, signature);

  if (located.status !== 'VERIFIED') {
    return located;
  }

  try {
    const canonicalOrder = buildCanonicalEventOrder({
      slot,
      transactionIndex: located.transactionIndex,
      instructionIndex,
      eventIndex: 0
    });

    return {
      status: 'VERIFIED',
      signature,
      canonicalOrder
    };
  } catch (error) {
    return {
      status: 'REJECTED',
      reason: error.message
    };
  }
}
