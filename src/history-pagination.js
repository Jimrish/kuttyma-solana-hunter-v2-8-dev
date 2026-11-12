import {
  getWalletSignatures,
  validateWalletAddress
} from './helius-provider.js';

export const HISTORY_LIMITS = Object.freeze({
  pageSize: 100,
  maxPages: 20,
  maxSignatures: 2000
});

export async function paginateWalletHistory(
  fetchPage,
  {
    pageSize = 100,
    maxPages = 20,
    maxSignatures = 2000,
    before: startBefore = null
  } = {}
) {
  if (typeof fetchPage !== 'function') {
    throw new Error('A signature page fetcher is required');
  }

  if (
    !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
    !Number.isInteger(maxPages) || maxPages < 1 ||
    !Number.isInteger(maxSignatures) || maxSignatures < 1
  ) {
    throw new Error('Invalid pagination safety limits');
  }

  const signatures = [];
  const seen = new Set();
  const cursors = new Set();

  let before = startBefore;
  let nextCursor = startBefore;
  let pagesFetched = 0;
  let completePagination = false;
  let terminationReason = 'NOT_STARTED';
  let errorMessage = null;

  while (pagesFetched < maxPages && signatures.length < maxSignatures) {
    const requestLimit = Math.min(
      pageSize,
      maxSignatures - signatures.length
    );

    let page;

    try {
      page = await fetchPage({
        limit: requestLimit,
        before
      });
    } catch (error) {
      terminationReason = 'RPC_ERROR';
      errorMessage = String(error?.message || 'Unknown RPC error');
      break;
    }

    pagesFetched++;

    if (!Array.isArray(page) || page.length > requestLimit) {
      terminationReason = 'INVALID_PAGE_RESPONSE';
      break;
    }

    if (page.length === 0) {
      completePagination = true;
      terminationReason = 'END_OF_AVAILABLE_SIGNATURES';
      break;
    }

    let duplicateFound = false;

    for (const item of page) {
      if (
        !item ||
        typeof item.signature !== 'string' ||
        item.signature.length < 80
      ) {
        terminationReason = 'INVALID_SIGNATURE_RECORD';
        duplicateFound = true;
        break;
      }

      if (seen.has(item.signature)) {
        terminationReason = 'DUPLICATE_SIGNATURE';
        duplicateFound = true;
        break;
      }

      seen.add(item.signature);
      signatures.push(item);
    }

    if (duplicateFound) break;

    nextCursor = page[page.length - 1].signature;

    if (signatures.length >= maxSignatures) {
      terminationReason = 'SIGNATURE_LIMIT_REACHED';
      break;
    }

    if (page.length < requestLimit) {
      completePagination = true;
      terminationReason = 'END_OF_AVAILABLE_SIGNATURES';
      break;
    }

    if (cursors.has(nextCursor) || nextCursor === before) {
      terminationReason = 'REPEATED_CURSOR';
      break;
    }

    cursors.add(nextCursor);
    before = nextCursor;
  }

  if (!completePagination && terminationReason === 'NOT_STARTED') {
    terminationReason = 'SAFETY_LIMIT_REACHED';
  }

  return {
    signatures,
    signatureCount: signatures.length,
    pagesFetched,
    completePagination,
    terminationReason,
    errorMessage,
    nextCursor,
    historicalCoverageVerified: false
  };
}

export async function fetchWalletSignatureHistory(
  address,
  options = {}
) {
  if (!validateWalletAddress(address)) {
    throw new Error('Invalid wallet address');
  }

  return paginateWalletHistory(
    ({ limit, before }) =>
      getWalletSignatures(address, { limit, before }),
    options
  );
}
