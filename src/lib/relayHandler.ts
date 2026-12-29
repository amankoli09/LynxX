import {
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { parseSponsorshipLimit, SponsorshipBudget } from './sponsorshipBudget';
import {
  MAX_RELAY_FEE_PER_OPERATION,
  MAX_RELAY_XDR_LENGTH,
  RelayPolicyError,
  validateRelayTransaction,
} from './relayPolicy';

class BodyTooLargeError extends Error {}

// Limit the entire request as well as the decoded envelope.
async function readRelayBody(request: Request): Promise<unknown> {
  const limit = MAX_RELAY_XDR_LENGTH + 1024;
  const declared = request.headers.get('content-length');
  if (declared && Number(declared) > limit) throw new BodyTooLargeError('Body too large');
  if (!request.body) throw new Error('Missing body');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new BodyTooLargeError('Body too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

const sponsorshipBudget = new SponsorshipBudget();

// Per-instance protection. Production deployments also need shared budgets.
const sponsorshipWindows = new Map<string, { count: number; until: number }>();
function reserveSponsorship(source: string): boolean {
  const now = Date.now();
  for (const [key, window] of sponsorshipWindows) {
    if (window.until <= now) sponsorshipWindows.delete(key);
  }
  const window = sponsorshipWindows.get(source);
  if (!window) {
    sponsorshipWindows.set(source, { count: 1, until: now + 60_000 });
    return true;
  }
  if (window.count >= 10) return false;
  window.count++;
  return true;
}

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function handleRelay(request: Request, field: 'xdr' | 'innerTxXdr'): Promise<Response> {
  const network = process.env.STELLAR_NETWORK || 'testnet';
  if (network !== 'testnet' && network !== 'mainnet') {
    return json({ error: 'Relayer network is not configured' }, 503);
  }
  const passphrase = network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
  if (process.env.NETWORK_PASSPHRASE && process.env.NETWORK_PASSPHRASE !== passphrase) {
    return json({ error: 'Relayer network configuration mismatch' }, 503);
  }
  const budgetLimit = parseSponsorshipLimit(process.env.RELAYER_BUDGET_STROOPS_PER_MINUTE);
  if (budgetLimit === null) return json({ error: 'Invalid sponsorship budget configuration' }, 503);
  const secret = process.env.RELAYER_SECRET_KEY;
  const allowedSources = (process.env.RELAYER_ALLOWED_SOURCES || '')
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (!secret || !allowedSources.length) {
    return json({ error: 'Relayer sponsorship is not configured' }, 503);
  }

  let body: unknown;
  try {
    body = await readRelayBody(request);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return json({ error: 'Request body too large' }, 413);
    }
    return json({ error: 'Request body must be JSON' }, 400);
  }
  const xdr = body && typeof body === 'object' ? (body as Record<string, unknown>)[field] : null;
  if (typeof xdr !== 'string') return json({ error: field + ' is required' }, 400);

  let transaction;
  try {
    transaction = validateRelayTransaction(xdr, passphrase, allowedSources);
  } catch (error) {
    return json({ error: error instanceof RelayPolicyError ? error.message : 'Invalid transaction' }, 400);
  }

  if (!reserveSponsorship(transaction.source)) {
    return json({ error: 'Sponsorship rate limit exceeded' }, 429);
  }

  let feeSource: Keypair;
  try {
    feeSource = Keypair.fromSecret(secret);
  } catch {
    return json({ error: 'Relayer is not configured' }, 503);
  }
  const server = new Horizon.Server(network === 'mainnet'
    ? 'https://horizon.stellar.org'
    : 'https://horizon-testnet.stellar.org');
  try {
    const baseFee = await server.fetchBaseFee();
    if (!Number.isSafeInteger(baseFee) || baseFee <= 0 || baseFee > MAX_RELAY_FEE_PER_OPERATION) {
      return json({ error: 'Network fee exceeds sponsorship limits' }, 503);
    }
    const feePerOperation = Math.max(baseFee, Number(transaction.fee));
    // A fee bump charges for the inner operations plus the fee-bump operation.
    // The SDK accepts a per-operation rate and computes the total itself.
    const maximumFee = BigInt(feePerOperation) * BigInt(transaction.operations.length + 1);
    if (!sponsorshipBudget.reserve(maximumFee, budgetLimit)) {
      return json({ error: 'Sponsorship budget exhausted' }, 429);
    }
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      feeSource, String(feePerOperation), transaction, passphrase,
    );
    feeBump.sign(feeSource);
    const result = await server.submitTransaction(feeBump);
    return json({ hash: result.hash, txHash: result.hash, ledger: result.ledger,
      success: true, network }, 200);
  } catch {
    return json({ error: 'Transaction could not be submitted' }, 502);
  }
}
