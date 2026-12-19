// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  Account, Asset, Keypair, Networks, Operation, TransactionBuilder,
} from '@stellar/stellar-sdk';
import { validateRelayTransaction } from './relayPolicy';

const now = 1_800_000_000;
const source = Keypair.random();
const destination = Keypair.random().publicKey();

function envelope(options: {
  sign?: boolean;
  maxTime?: number;
  fee?: string;
  asset?: Asset;
  extraOperation?: boolean;
} = {}) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), '10'), {
    fee: options.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: options.maxTime ?? now + 120 },
  }).addOperation(Operation.payment({
    destination, amount: '1', asset: options.asset ?? Asset.native(),
  }));
  if (options.extraOperation) builder.addOperation(Operation.payment({
    destination, amount: '1', asset: Asset.native(),
  }));
  const transaction = builder.build();
  if (options.sign !== false) transaction.sign(source);
  return transaction.toXDR();
}

const validate = (xdr: string, network = Networks.TESTNET, sources = [source.publicKey()]) =>
  validateRelayTransaction(xdr, network, sources, now);

describe('relay sponsorship policy', () => {
  it('accepts an authorized, signed native payment', () => {
    expect(validate(envelope()).source).toBe(source.publicKey());
  });
  it('rejects unauthorized and unsigned transactions', () => {
    expect(() => validate(envelope(), Networks.TESTNET, [])).toThrow('not authorized');
    expect(() => validate(envelope({ sign: false }))).toThrow('signature');
  });
  it('rejects signatures for another network', () => {
    expect(() => validate(envelope(), Networks.PUBLIC)).toThrow('signature');
  });
  it('rejects expired and excessively long time windows', () => {
    expect(() => validate(envelope({ maxTime: now }))).toThrow('time window');
    expect(() => validate(envelope({ maxTime: now + 301 }))).toThrow('time window');
  });
  it('rejects multiple operations, issued assets and excessive fees', () => {
    expect(() => validate(envelope({ extraOperation: true }))).toThrow('Exactly one');
    expect(() => validate(envelope({ asset: new Asset('USD', destination) }))).toThrow('native payments');
    expect(() => validate(envelope({ fee: '10001' }))).toThrow('fee exceeds');
  });
  it('rejects malformed envelopes', () => {
    expect(() => validate('invalid')).toThrow('Invalid transaction XDR');
  });
});
