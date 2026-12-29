import { kit } from "../components/Wallet";
export function buildCashtagChallenge(handle, address, timestamp) {
  return `lynxx:cashtag:${handle.toLowerCase()}:${address}:${timestamp}`;
}
export async function registerCashtag(handle, stellarAddress) {
  const clean = String(handle || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,20}$/.test(clean)) throw new Error("Cashtag must be 3–20 characters: a–z, 0–9, _ or -.");
  const timestamp = Date.now();
  const message = buildCashtagChallenge(clean, stellarAddress, timestamp);
  const result = await kit.signMessage(message, {
    address: stellarAddress, networkPassphrase: "Test SDF Network ; September 2015",
  });
  if (!result?.signedMessage) throw new Error("Message signing was cancelled or unsupported.");
  const res = await fetch("/api/cashtag", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle: clean, address: stellarAddress, signature: result.signedMessage, timestamp }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Registration failed.");
  return body;
}
