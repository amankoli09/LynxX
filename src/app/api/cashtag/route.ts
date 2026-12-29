import { Keypair, hash, StrKey } from '@stellar/stellar-sdk';
import { insertCashtag, getCashtagAddress, isConfigured } from '@/lib/db';
import { federationDomain } from '@/lib/federationResolver';

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
export async function POST(request: Request): Promise<Response> {
  if (!isConfigured()) return json({ error: 'Cashtag storage is not configured' }, 503);
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed;
  } catch { return json({ error: 'Request body must be JSON' }, 400); }
  const handle = String(body.handle ?? '').trim().toLowerCase();
  const address = String(body.address ?? '');
  const signature = String(body.signature ?? '');
  const timestamp = Number(body.timestamp ?? 0);
  if (!/^[a-z0-9_-]{3,20}$/.test(handle) || !StrKey.isValidEd25519PublicKey(address)) {
    return json({ error: 'Invalid handle or Stellar address.' }, 400);
  }
  if (!signature || !Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > 300_000) {
    return json({ error: 'A fresh wallet signature is required.' }, 400);
  }
  const message = `lynxx:cashtag:${handle}:${address}:${timestamp}`;
  try {
    const digest = hash(Buffer.from(`Stellar Signed Message:\n${message}`, 'utf8'));
    if (!Keypair.fromPublicKey(address).verify(digest, Buffer.from(signature, 'base64'))) throw new Error();
  } catch { return json({ error: 'Signature does not match the supplied address.' }, 401); }
  if (await getCashtagAddress(handle)) return json({ error: 'That cashtag is already taken.' }, 409);
  try {
    await insertCashtag(handle, address, federationDomain());
    return json({ ok: true, handle, address }, 201);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Registration failed' },
      error instanceof Error && error.message.includes('already taken') ? 409 : 503);
  }
}
