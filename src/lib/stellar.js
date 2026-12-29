import { StrKey } from "@stellar/stellar-sdk";

export const STROOPS = 10_000_000;
const STROOPS_BIG = 10_000_000n;

/** Parse decimal XLM exactly. Invalid or over-precision amounts return zero. */
export function toStroops(xlm) {
    const raw = String(xlm ?? "").trim();
    if (!/^(?:\d+)(?:\.\d{1,7})?$/.test(raw)) return 0n;
    const [whole, frac = ""] = raw.split(".");
    return BigInt(whole) * STROOPS_BIG + BigInt(frac.padEnd(7, "0"));
}

/** Convert for display. Large values may lose precision as JavaScript numbers. */
export function fromStroops(stroops) {
    return Number(BigInt(stroops)) / STROOPS;
}

export function isValidStellarAddress(address) {
    if (typeof address !== "string") return false;
    try {
        return StrKey.isValidEd25519PublicKey(address);
    } catch {
        return false;
    }
}

export function tierName(tier) {
    return ["None", "Bronze", "Silver", "Gold"][Number(tier)] ?? "None";
}

export function shortAddress(address) {
    return address ? `${address.slice(0, 4)}…${address.slice(-4)}` : "";
}
