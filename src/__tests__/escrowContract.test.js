// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Account, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { submitEscrowDeposit, submitEscrowRelease, servers } from "../lib/escrowContract";
import { kit } from "../components/Wallet";

vi.mock("../components/Wallet", () => ({
  kit: { signTransaction: vi.fn() }, connectWallet: vi.fn(),
}));
const sender = Keypair.random().publicKey();
const recipient = Keypair.random().publicKey();
const contractId = "CCIYIE3WDF5EEC4DL25JR2O4SAV2G3USARIBMCLWPIFQVUOIVDEN5FWI";
function setup(status = "SUCCESS") {
  const rpc = {
    prepareTransaction: vi.fn(async tx => tx),
    sendTransaction: vi.fn(async () => ({ status: "PENDING", hash: "hash" })),
    getTransaction: vi.fn(async () => ({ status, returnValue: nativeToScVal(7n, { type: "u64" }) })),
  };
  vi.spyOn(servers, "getHorizonServer").mockReturnValue({
    loadAccount: vi.fn(async () => new Account(sender, "1")),
  });
  vi.spyOn(servers, "getRpcServer").mockReturnValue(rpc);
  return rpc;
}
beforeEach(() => {
  vi.restoreAllMocks();
  kit.signTransaction.mockImplementation(async xdr => ({ signedTxXdr: xdr }));
});
describe("escrow client", () => {
  it("creates and deposits in one invocation and uses the confirmed id", async () => {
    const rpc = setup();
    const result = await submitEscrowDeposit({ senderAddress: sender, recipient, contractId, amount: "25", token: "XLM" });
    expect(result).toMatchObject({ success: true, escrowId: "7", txHash: "hash" });
    const tx = rpc.prepareTransaction.mock.calls[0][0];
    expect(tx.operations).toHaveLength(1);
    expect(kit.signTransaction).toHaveBeenCalledTimes(1);
  });
  it("propagates on-chain failure", async () => {
    setup("FAILED");
    await expect(submitEscrowRelease({ escrowId: "7", recipientAddress: sender, contractId }))
      .rejects.toThrow("rejected on-chain");
  });
  it("requires an escrow id and recipient", async () => {
    await expect(submitEscrowRelease({ recipientAddress: sender, contractId })).rejects.toThrow("escrow id");
    await expect(submitEscrowDeposit({ senderAddress: sender, contractId, amount: 1 })).rejects.toThrow("recipient");
  });
});
