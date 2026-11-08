import bs58 from 'bs58';

export function isValidTransactionSignature(signature) {
  if (typeof signature !== 'string') return false;

  try {
    const decoded = bs58.decode(signature);
    return decoded.length === 64 && bs58.encode(decoded) === signature;
  } catch {
    return false;
  }
}
