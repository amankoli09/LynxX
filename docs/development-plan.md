# Wallet development plan

## Completed

- Added SDK direct-payment history with cursor pagination, direction and asset
  metadata. Added mocked Horizon tests for pagination, self payments, invalid
  options, disconnection and provider failures.

## Planned

1. Add transaction status lookup with explicit pending, successful and
   unsuccessful states. Test missing hashes and Horizon outages.
2. Add payment history to the dashboard with loading, empty and retry states.
   Preserve the cursor when a page contains no direct payments.
3. Add integration tests against Stellar testnet for history pagination and
   sponsored transfers. Keep credentials outside the repository.
4. Design a shared atomic sponsorship budget for multi-instance deployments.

These items are planned work. Completion requires code and verification.
