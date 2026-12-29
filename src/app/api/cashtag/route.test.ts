// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Keypair, hash } from '@stellar/stellar-sdk';
import { POST } from './route';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function request(body: unknown) {
  return new Request('http://localhost/api/cashtag', { method: 'POST', body: JSON.stringify(body) });
}
describe('cashtag registration', () => {
  it('requires a fresh signature from the address before inserting', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'server-secret');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const key = Keypair.random();
    const timestamp = Date.now();
    const address = key.publicKey();
    const message = `Stellar Signed Message:\nlynxx:cashtag:alice:${address}:${timestamp}`;
    const signature = key.sign(hash(Buffer.from(message))).toString('base64');
    expect((await POST(request({ handle: 'alice', address, timestamp, signature: 'invalid' }))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await POST(request({ handle: 'alice', address, timestamp, signature }))).status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.apikey).toBe('server-secret');
  });
  it('rejects expired challenges and malformed bodies', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'secret');
    expect((await POST(request(null))).status).toBe(400);
    expect((await POST(request({ handle: 'alice', address: Keypair.random().publicKey(),
      timestamp: 1, signature: 'abc' }))).status).toBe(400);
  });
});
