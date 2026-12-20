# LynxX relay development evidence

## Scope and baseline

Repository https://github.com/amankoli09/LynxX

The reviewed main baseline was `507f854`. Both relay endpoints accepted
arbitrary inner transactions and could spend the relayer account's fees.
The existing branch `codex/ci-and-relayer-hardening` contained commits
`4a50224` (CI tooling and test isolation) and `f2ec233` (shared relay
authorization policy). This work builds on those commits. They were already
present on that branch when the review began.

The repository already included wallet connection, XLM transfers, balance
lookup, Soroban contracts and a fee-bump relayer. This change does not
introduce those features.

## Changes on this branch

- Both relay routes use a shared policy requiring an allowlisted source,
  a valid source signature on the selected network, one native payment,
  a short validity window and a bounded fee.
- The new process-local sponsorship budget reserves the maximum fee before
  signing. It rejects requests over the configured window limit and retains
  reservations after submission failures. Invalid budget configuration fails
  closed.
- Added unit tests for budget exhaustion, reset and invalid configuration,
  plus HTTP-boundary tests for rejection before submission.
- See [relay configuration](relay-sponsorship.md) for deployment settings.

## Verification

With Node 20.20.2 and dependencies installed from the frozen lockfile:

- `./node_modules/.bin/vitest run` passed 15 files and 112 tests.
- `./node_modules/.bin/tsc --noEmit` passed.

Tests use generated keys and mocked Horizon responses. No live network
submission was performed. The budget is process-local, resets on restart and
does not protect aggregate spending across instances. Production deployment
needs a shared atomic budget and monitoring. Contract tests and a production
build were not run in this verification.

## Appeal use

Link the actual branch commits and their test changes when describing this
work. Include the baseline and limitations above. The rejection rationale was
not provided, so this record makes no claim about eligibility or an appeal
outcome.
