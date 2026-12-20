// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Account, Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder,
} from '@stellar/stellar-sdk';
import { handleRelay } from './relayHandler';

function fixture() {
  const source = Keypair.random();
  const sponsor = Keypair.random();
  const transaction = new TransactionBuilder(new Account(source.publicKey(), '42'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.payment({
    destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1',
  })).setTimeout(120).build();
  transaction.sign(source);
  vi.stubEnv('STELLAR_NETWORK', 'testnet');
  vi.stubEnv('NETWORK_PASSPHRASE', Networks.TESTNET);
  vi.stubEnv('RELAYER_SECRET_KEY', sponsor.secret());
  vi.stubEnv('RELAYER_ALLOWED_SOURCES', source.publicKey());
  return { source, sponsor, xdr: transaction.toXDR() };
}

function request(body: unknown) {
  return new Request('http://localhost/api/relay', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('relay HTTP boundary', () => {
  it('submits a signed fee bump for an authorized payment', async () => {
    const { sponsor, xdr } = fixture();
    vi.spyOn(Horizon.Server.prototype, 'fetchBaseFee').mockResolvedValue(100);
    const submit = vi.spyOn(Horizon.Server.prototype, 'submitTransaction')
      .mockResolvedValue({ hash: 'test-hash', ledger: 12 } as never);
    const response = await handleRelay(request({ innerTxXdr: xdr }), 'innerTxXdr');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ txHash: 'test-hash', ledger: 12 });
    const submitted = submit.mock.calls[0][0];
    expect(submitted.feeSource).toBe(sponsor.publicKey());
    expect(submitted.signatures).toHaveLength(1);
    expect(submitted.fee).toBe('200');
  });

  it('fails closed on missing configuration and invalid envelopes', async () => {
    fixture();
    vi.stubEnv('RELAYER_ALLOWED_SOURCES', '');
    expect((await handleRelay(request({ xdr: 'invalid' }), 'xdr')).status).toBe(503);
    fixture();
    expect((await handleRelay(request({ xdr: 'invalid' }), 'xdr')).status).toBe(400);
  });

  it('refuses to submit when the fee exceeds the configured budget', async () => {
    const { xdr } = fixture();
    vi.stubEnv('RELAYER_BUDGET_STROOPS_PER_MINUTE', '199');
    vi.spyOn(Horizon.Server.prototype, 'fetchBaseFee').mockResolvedValue(100);
    const submit = vi.spyOn(Horizon.Server.prototype, 'submitTransaction');
    const response = await handleRelay(request({ xdr }), 'xdr');
    expect(response.status).toBe(429);
    expect(submit).not.toHaveBeenCalled();
  });

  it('fails closed for an invalid budget configuration', async () => {
    const { xdr } = fixture();
    vi.stubEnv('RELAYER_BUDGET_STROOPS_PER_MINUTE', 'invalid');
    expect((await handleRelay(request({ xdr }), 'xdr')).status).toBe(503);
  });

  it('does not expose provider errors', async () => {
    const { xdr } = fixture();
    vi.spyOn(Horizon.Server.prototype, 'fetchBaseFee').mockRejectedValue(new Error('private detail'));
    const response = await handleRelay(request({ xdr }), 'xdr');
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('private detail');
  });

  it('rejects oversized requests before parsing', async () => {
    fixture();
    expect((await handleRelay(request({ xdr: 'a'.repeat(40_000) }), 'xdr')).status).toBe(400);
  });
});
