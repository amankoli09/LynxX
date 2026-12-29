 // @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { toStroops, isValidStellarAddress } from './stellar';
describe('exact Stellar input parsing', () => {
  it('parses decimal strings without floating point multiplication', () => {
    expect(toStroops('1234567.8912345')).toBe(12345678912345n);
    expect(toStroops('0.0000001')).toBe(1n);
    for (const input of ['1abc', '1.12345678', '-1', '1e4']) expect(toStroops(input)).toBe(0n);
  });
  it('checks address checksums', () => {
    const address = Keypair.random().publicKey();
    expect(isValidStellarAddress(address)).toBe(true);
    const altered = address.slice(0, -1) + (address.endsWith('A') ? 'B' : 'A');
    expect(isValidStellarAddress(altered)).toBe(false);
  });
});
