/** A process-local fixed-window budget. Reservations are never refunded because
 * a submission error can occur after the network has accepted a transaction.
 */
export class SponsorshipBudget {
  private windowStart: number | undefined;
  private spent = 0n;

  constructor(private readonly windowMs = 60_000) {}

  reserve(cost: bigint, limit: bigint, now = Date.now()): boolean {
    if (cost <= 0n || limit <= 0n || cost > limit) return false;
    if (this.windowStart === undefined || now < this.windowStart ||
        now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.spent = 0n;
    }
    if (this.spent + cost > limit) return false;
    this.spent += cost;
    return true;
  }
}

/** Parse a bounded integer in stroops. Invalid configuration fails closed. */
export function parseSponsorshipLimit(value: string | undefined): bigint | null {
  if (value === undefined) return 100_000n;
  if (!/^[1-9]\d{0,11}$/.test(value)) return null;
  return BigInt(value);
}
