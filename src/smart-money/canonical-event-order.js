function isIndex(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function signaturesFromBlockEntry(entry) {
  const tx = entry?.transaction;

  if (Array.isArray(tx?.signatures)) return tx.signatures;
  if (Array.isArray(tx?.transaction?.signatures)) {
    return tx.transaction.signatures;
  }
  if (Array.isArray(entry?.signatures)) return entry.signatures;

  return [];
}

export function findTransactionIndexInBlock(block, signature) {
  if (typeof signature !== 'string' || !signature.trim()) {
    return {
      status: 'REJECTED',
      reason: 'Invalid transaction signature'
    };
  }

  if (!block || !Array.isArray(block.transactions)) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Finalized block transaction list unavailable'
    };
  }

  const matches = [];

  for (let index = 0; index < block.transactions.length; index += 1) {
    const signatures = signaturesFromBlockEntry(block.transactions[index]);

    if (signatures.includes(signature)) {
      matches.push(index);
    }
  }

  if (matches.length === 0) {
    return {
      status: 'UNAVAILABLE',
      reason: 'Signature not found in finalized block'
    };
  }

  if (matches.length !== 1) {
    return {
      status: 'REJECTED',
      reason: 'Duplicate signature entries in finalized block'
    };
  }

  return {
    status: 'VERIFIED',
    transactionIndex: matches[0],
    signature
  };
}

export function buildCanonicalEventOrder({
  slot,
  transactionIndex,
  instructionIndex,
  eventIndex = 0
}) {
  const fields = {
    slot,
    transactionIndex,
    instructionIndex,
    eventIndex
  };

  for (const [name, value] of Object.entries(fields)) {
    if (!isIndex(value)) {
      throw new Error(`Invalid canonical order field: ${name}`);
    }
  }

  return {
    slot,
    transactionIndex,
    instructionIndex,
    eventIndex
  };
}

export function isCanonicalEventOrder(order) {
  return Boolean(
    order &&
    isIndex(order.slot) &&
    isIndex(order.transactionIndex) &&
    isIndex(order.instructionIndex) &&
    isIndex(order.eventIndex)
  );
}

export function compareCanonicalEventOrder(a, b) {
  if (!isCanonicalEventOrder(a) || !isCanonicalEventOrder(b)) {
    throw new Error('Cannot compare invalid canonical event order');
  }

  for (const field of [
    'slot',
    'transactionIndex',
    'instructionIndex',
    'eventIndex'
  ]) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }

  return 0;
}

export function assertUniqueCanonicalEventOrders(events) {
  if (!Array.isArray(events)) {
    throw new Error('Events must be an array');
  }

  const seen = new Set();

  for (const event of events) {
    const order = event?.canonicalOrder;

    if (!isCanonicalEventOrder(order)) {
      throw new Error('Event is missing valid canonical ordering evidence');
    }

    const key = [
      order.slot,
      order.transactionIndex,
      order.instructionIndex,
      order.eventIndex
    ].join(':');

    if (seen.has(key)) {
      throw new Error(`Duplicate canonical event order: ${key}`);
    }

    seen.add(key);
  }

  return true;
}
