# Relayer sponsorship policy

The `/api/relay` and `/api/relay-tx` endpoints share a server-side policy.
They accept a single signed native XLM payment from a classic account explicitly
authorized for sponsorship. Other operation types, issued assets, nested fee
bumps, multisignature-only authorization and unbounded transactions are outside
this policy and are rejected.

## Configuration

- `STELLAR_NETWORK` selects `testnet` (default) or `mainnet`.
- `RELAYER_ALLOWED_SOURCES` is a comma-separated list of authorized Stellar
  public account addresses. An empty list disables sponsorship.
- `RELAYER_SECRET_KEY` supplies the fee-paying account key through the server's
  secret management system. Never commit it or expose it to browser code.
- If `NETWORK_PASSPHRASE` is set, it must match the selected network.

The relayer verifies the source signature against the selected network, limits
transaction validity to five minutes and caps the fee at 10,000 stroops per
operation. The fee bump includes an additional fee operation. Both endpoints
use the standard Horizon endpoint for the selected network.

- `RELAYER_BUDGET_STROOPS_PER_MINUTE` caps the process-local reserved fee
  total per fixed 60-second window. The default is 100,000 stroops. Invalid
  values disable sponsorship. Reservations are retained on submission failure
  because the network may already have accepted the transaction.

## Operational limits

A per-instance limit allows ten submissions per source per minute. The global
process-local budget reserves the maximum fee before signing. It resets on
process restart and is independent on each instance. Fixed windows can allow
bursts at boundaries.
An authorized source can still request repeated payments across instances. Deploy a shared
per-source budget, distributed rate limits, monitoring and key rotation before enabling
sponsorship for a production population. This policy does not establish
multisignature authorization or support Soroban invocations. Review a
separate policy before enabling those transaction types.

## Validation

Run `pnpm test` for the relay policy tests and `pnpm lint` for TypeScript
validation. Use public testnet accounts and synthetic signed transactions for
integration testing.

The Stellar SDK's `buildFeeBumpTransaction` accepts a per-operation fee rate.
The SDK multiplies it by the number of operations including the fee bump.
The sponsorship reservation uses the resulting maximum total.
