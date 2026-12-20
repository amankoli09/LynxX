// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseSponsorshipLimit, SponsorshipBudget } from './sponsorshipBudget';

describe('sponsorship budget', () => {
  it('reserves across requests and resets only at the window boundary', () => {
    const budget = new SponsorshipBudget(1000);
    expect(budget.reserve(200n, 400n, 100)).toBe(true);
    expect(budget.reserve(200n, 400n, 1099)).toBe(true);
    expect(budget.reserve(1n, 400n, 1099)).toBe(false);
    expect(budget.reserve(400n, 400n, 1100)).toBe(true);
  });

  it('rejects invalid costs and limits without consuming budget', () => {
    const budget = new SponsorshipBudget();
    expect(budget.reserve(0n, 100n, 1)).toBe(false);
    expect(budget.reserve(101n, 100n, 1)).toBe(false);
    expect(budget.reserve(1n, 0n, 1)).toBe(false);
    expect(budget.reserve(100n, 100n, 1)).toBe(true);
  });

  it('requires a positive bounded integer configuration', () => {
    expect(parseSponsorshipLimit(undefined)).toBe(100_000n);
    expect(parseSponsorshipLimit('123')).toBe(123n);
    for (const value of ['', '0', '-1', '1.5', '1e6', ' 12', '9999999999999']) {
      expect(parseSponsorshipLimit(value)).toBeNull();
    }
  });
});
