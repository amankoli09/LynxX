# LynxX wallet development roadmap

## Baseline

The current branch includes wallet connection, signing, XLM transfers and
balance lookup. Direct-payment history is available in the SDK. The shared
relay policy restricts sponsorship to authorized signed native payments and
has a process-local spending budget. See [relay policy](security/relay-sponsorship.md)
and [development evidence](security/development-evidence.md).

The dashboard history integration and distributed spending controls below
remain planned. Existing activity UI and local records should be reviewed
before replacing or combining them with network history.

## Delivery sequence

### 1. Transaction status lookup

- Add a read-only SDK method for a validated transaction hash on the
  configured network. Define how Horizon 404 responses and service failures
  differ from a confirmed failed transaction.
- Return typed results and document the limits of interpreting a missing
  transaction. Add bounded polling with cancellation if needed by callers.
- Acceptance: tests cover invalid hashes, found success and failure,
  missing transactions, network errors and cancellation where supported.

### 2. Dashboard payment history

Depends on the existing SDK history API.

- Connect the activity panel to paginated history for the active account and
  network. Display direction, amount, asset and explorer links.
- Provide loading, empty, error, retry and load-more states. Keep advancing
  the cursor through pages without direct payments.
- Clear stale data on account or network changes and ignore late responses.
- Acceptance: component tests cover each state, pagination and account
  switches. Verify the explorer links use the selected network.

### 3. Testnet integration checks

Depends on history and status interfaces.

- Add opt-in testnet checks for pagination, transaction lookup and sponsored
  transfers. Keep secrets in the test environment and avoid logging XDR or keys.
- Document setup, funding requirements, cleanup and how to run the checks.
- Acceptance: record reproducible test results with public transaction hashes
  when available. Keep default CI independent of funded accounts.

### 4. Shared sponsorship controls

Required before production use across multiple instances.

- Choose a shared store and implement atomic per-source and global fee
  reservations with expiry. Define behavior for retries and ambiguous
  submissions without prematurely releasing reservations.
- Fail closed when the store is unavailable. Add operational metrics without
  recording secrets, and document key rotation and incident response.
- Acceptance: concurrency tests demonstrate the budget cannot be exceeded
  across instances. Test store outages, window boundaries and retries.

### 5. Release and review

Depends on the preceding production controls and integration checks.

- Run SDK, application and contract checks in CI and review dependency
  and security findings.
- Review the user-facing flow on testnet and record known limitations.
- Link merged commits, test results and reproducible instructions in the
  appeal. Separate completed work from planned milestones.

## Daily development cadence

Pick a small item from the earliest unblocked milestone. Record the issue,
implementation commit, tests run and remaining risks. Review acceptance
criteria before marking a milestone complete. Dates and owners are assigned
when work is scheduled.
