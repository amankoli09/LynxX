import {
  FeeBumpTransaction,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

export const MAX_RELAY_XDR_LENGTH = 32_768;
export const MAX_RELAY_FEE_PER_OPERATION = 10_000;
const MAX_VALIDITY_SECONDS = 300;

export class RelayPolicyError extends Error {}

/**
 * Sponsorship is limited to explicitly authorized classic accounts and a single
 * native payment. Other envelopes require a separately reviewed policy.
 */
export function validateRelayTransaction(
  xdr: string,
  networkPassphrase: string,
  allowedSources: readonly string[],
  nowSeconds = Math.floor(Date.now() / 1000),
): Transaction {
  if (!xdr || xdr.length > MAX_RELAY_XDR_LENGTH) {
    throw new RelayPolicyError('Invalid transaction size.');
  }

  let transaction: Transaction | FeeBumpTransaction;
  try {
    transaction = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    throw new RelayPolicyError('Invalid transaction XDR.');
  }
  if (transaction instanceof FeeBumpTransaction) {
    throw new RelayPolicyError('Nested fee bumps are not supported.');
  }
  if (!StrKey.isValidEd25519PublicKey(transaction.source) ||
      !allowedSources.includes(transaction.source)) {
    throw new RelayPolicyError('Transaction source is not authorized for sponsorship.');
  }
  if (transaction.operations.length !== 1) {
    throw new RelayPolicyError('Exactly one native payment is required.');
  }
  const operation = transaction.operations[0];
  if (operation.type !== 'payment' || !operation.asset.isNative() ||
      (operation.source && operation.source !== transaction.source)) {
    throw new RelayPolicyError('Only native payments from the transaction source are supported.');
  }
  const maxTime = Number(transaction.timeBounds?.maxTime);
  const minTime = Number(transaction.timeBounds?.minTime ?? 0);
  if (!Number.isSafeInteger(maxTime) || !Number.isSafeInteger(minTime) ||
      maxTime <= nowSeconds || maxTime > nowSeconds + MAX_VALIDITY_SECONDS ||
      minTime > nowSeconds || minTime < 0) {
    throw new RelayPolicyError('A current, short transaction time window is required.');
  }
  if (BigInt(transaction.fee) > BigInt(MAX_RELAY_FEE_PER_OPERATION)) {
    throw new RelayPolicyError('Transaction fee exceeds the sponsorship limit.');
  }

  const sourceKey = Keypair.fromPublicKey(transaction.source);
  const signedBySource = transaction.signatures.some((signature) => {
    try {
      return sourceKey.verify(transaction.hash(), signature.signature());
    } catch {
      return false;
    }
  });
  if (!signedBySource) {
    throw new RelayPolicyError('A valid source signature is required.');
  }
  return transaction;
}
