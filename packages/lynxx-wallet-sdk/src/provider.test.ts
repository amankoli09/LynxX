import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, Account, Horizon } from "@stellar/stellar-sdk";

const authModal = vi.fn();
const signTransaction = vi.fn();
const init = vi.fn();

const loadAccount = vi.fn();
const fetchBaseFee = vi.fn();
const submitTransaction = vi.fn();
const paymentCall = vi.fn();
const paymentCursor = vi.fn();
const paymentLimit = vi.fn();
const paymentOrder = vi.fn();
const paymentAccount = vi.fn();
const paymentQuery = {
  forAccount: paymentAccount,
  order: paymentOrder,
  limit: paymentLimit,
  cursor: paymentCursor,
  call: paymentCall,
};
paymentAccount.mockReturnValue(paymentQuery);
paymentOrder.mockReturnValue(paymentQuery);
paymentLimit.mockReturnValue(paymentQuery);
paymentCursor.mockReturnValue(paymentQuery);

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: { init, authModal, signTransaction },
  Networks: {
    TESTNET: "Test SDF Network ; September 2015",
    PUBLIC: "Public Global Stellar Network ; September 2015",
  },
}));

vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => [],
}));

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    Horizon: {
      Server: vi.fn().mockImplementation(function () { return ({
        loadAccount,
        fetchBaseFee,
        submitTransaction,
        payments: () => paymentQuery,
      }); }),
    },
  };
});

const { LynxxWalletProvider } = await import("./provider");

describe("LynxxWalletProvider", () => {
  beforeEach(() => {
    authModal.mockReset();
    signTransaction.mockReset();
    loadAccount.mockReset();
    fetchBaseFee.mockReset();
    submitTransaction.mockReset();
    vi.mocked(Horizon.Server).mockClear();
  });

  it("connects and stores the address", async () => {
    authModal.mockResolvedValue({ address: "GABC" });
    const provider = new LynxxWalletProvider();

    const address = await provider.connect();

    expect(address).toBe("GABC");
    expect(provider.getAddress()).toBe("GABC");
    expect(provider.isConnected()).toBe(true);
  });

  it("throws a ModalClosed error when the wallet modal is dismissed", async () => {
    authModal.mockRejectedValue(new Error("closed"));
    const provider = new LynxxWalletProvider();

    await expect(provider.connect()).rejects.toMatchObject({
      code: "ModalClosed",
    });
  });

  it("throws a NotConnected error when signing before connecting", async () => {
    const provider = new LynxxWalletProvider();

    await expect(provider.signTransaction("xdr")).rejects.toMatchObject({
      code: "NotConnected",
    });
  });

  it("signs a transaction once connected", async () => {
    authModal.mockResolvedValue({ address: "GABC" });
    signTransaction.mockResolvedValue({ signedTxXdr: "signed-xdr" });
    const provider = new LynxxWalletProvider();
    await provider.connect();

    const signed = await provider.signTransaction("unsigned-xdr");

    expect(signed).toBe("signed-xdr");
    expect(signTransaction).toHaveBeenCalledWith("unsigned-xdr", {
      networkPassphrase: "Test SDF Network ; September 2015",
      address: "GABC",
    });
  });

  it("throws a SigningRejected error when the wallet rejects signing", async () => {
    authModal.mockResolvedValue({ address: "GABC" });
    signTransaction.mockRejectedValue(new Error("rejected"));
    const provider = new LynxxWalletProvider();
    await provider.connect();

    await expect(provider.signTransaction("unsigned-xdr")).rejects.toMatchObject({
      code: "SigningRejected",
    });
  });

  it("clears state on disconnect", async () => {
    authModal.mockResolvedValue({ address: "GABC" });
    const provider = new LynxxWalletProvider();
    await provider.connect();

    provider.disconnect();

    expect(provider.getAddress()).toBeNull();
    expect(provider.isConnected()).toBe(false);
  });

  describe("getBalance", () => {
    it("throws NotConnected if wallet is not connected", async () => {
      const provider = new LynxxWalletProvider();
      await expect(provider.getBalance()).rejects.toMatchObject({
        code: "NotConnected",
      });
    });

    it("successfully retrieves native XLM balance on Testnet", async () => {
      const address = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address });
      const provider = new LynxxWalletProvider({ network: "TESTNET" });
      await provider.connect();

      loadAccount.mockResolvedValue({
        balances: [
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            balance: "100.0000000",
          },
          { asset_type: "native", balance: "42.5000000" },
        ],
      });

      const balance = await provider.getBalance();

      expect(loadAccount).toHaveBeenCalledWith(address);
      expect(Horizon.Server).toHaveBeenCalledWith(
        "https://horizon-testnet.stellar.org",
      );
      expect(balance).toBe("42.5000000");
    });

    it("successfully retrieves native XLM balance on Mainnet", async () => {
      const address = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address });
      const provider = new LynxxWalletProvider({ network: "PUBLIC" });
      await provider.connect();

      loadAccount.mockResolvedValue({
        balances: [{ asset_type: "native", balance: "1000.1234567" }],
      });

      const balance = await provider.getBalance();

      expect(loadAccount).toHaveBeenCalledWith(address);
      expect(Horizon.Server).toHaveBeenCalledWith(
        "https://horizon.stellar.org",
      );
      expect(balance).toBe("1000.1234567");
    });

    it("throws LynxxWalletError when Horizon loadAccount fails", async () => {
      const address = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address });
      const provider = new LynxxWalletProvider();
      await provider.connect();

      loadAccount.mockRejectedValue(new Error("Account not found"));

      await expect(provider.getBalance()).rejects.toMatchObject({
        code: "WALLET_REQUEST_FAILED",
      });
    });

    it("throws LynxxWalletError if native balance is missing", async () => {
      const address = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address });
      const provider = new LynxxWalletProvider();
      await provider.connect();

      loadAccount.mockResolvedValue({
        balances: [
          {
            asset_type: "credit_alphanum4",
            asset_code: "USDC",
            balance: "100.0000000",
          },
        ],
      });

      await expect(provider.getBalance()).rejects.toMatchObject({
        code: "BalanceNotFound",
      });
    });
  });

  describe("getPaymentHistory", () => {
    it("requires a connected wallet and validates pagination", async () => {
      const provider = new LynxxWalletProvider();
      await expect(provider.getPaymentHistory()).rejects.toMatchObject({ code: "NotConnected" });
      authModal.mockResolvedValue({ address: "GABC" });
      await provider.connect();
      for (const options of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { cursor: "bad" }]) {
        await expect(provider.getPaymentHistory(options)).rejects.toMatchObject({ code: "InvalidHistoryOptions" });
      }
    });

    it("maps direct payments and advances using the last scanned record", async () => {
      authModal.mockResolvedValue({ address: "GABC" });
      const provider = new LynxxWalletProvider();
      await provider.connect();
      const base = { type: "payment", id: "1", transaction_hash: "hash", created_at: "date",
        amount: "1.0000000", asset_type: "native" };
      paymentCall.mockResolvedValue({ records: [
        { ...base, from: "GABC", to: "GDEF", paging_token: "30" },
        { ...base, from: "GDEF", to: "GABC", asset_type: "credit_alphanum4",
          asset_code: "USD", asset_issuer: "GISS", paging_token: "20" },
        { type: "path_payment", paging_token: "10" },
      ] });
      const page = await provider.getPaymentHistory({ limit: 3, cursor: "40" });
      expect(paymentAccount).toHaveBeenCalledWith("GABC");
      expect(paymentOrder).toHaveBeenCalledWith("desc");
      expect(paymentCursor).toHaveBeenCalledWith("40");
      expect(page.nextCursor).toBe("10");
      expect(page.payments.map(p => p.direction)).toEqual(["sent", "received"]);
      expect(page.payments[0].asset).toEqual({ type: "native", code: "XLM" });
      expect(page.payments[1].asset).toEqual({ type: "credit_alphanum4", code: "USD", issuer: "GISS" });
    });

    it("handles self payments, end of history and Horizon failures", async () => {
      authModal.mockResolvedValue({ address: "GABC" });
      const provider = new LynxxWalletProvider();
      await provider.connect();
      paymentCall.mockResolvedValue({ records: [{ type: "payment", from: "GABC", to: "GABC",
        asset_type: "native", amount: "2", paging_token: "1" }] });
      const page = await provider.getPaymentHistory();
      expect(page.payments[0].direction).toBe("self");
      expect(page.nextCursor).toBeNull();
      paymentCall.mockRejectedValue(new Error("offline"));
      await expect(provider.getPaymentHistory()).rejects.toMatchObject({ code: "WALLET_REQUEST_FAILED" });
    });
  });

  describe("sendXLM", () => {
    it("throws NotConnected if wallet is not connected", async () => {
      const provider = new LynxxWalletProvider();
      const destination = Keypair.random().publicKey();
      await expect(provider.sendXLM(destination, "10")).rejects.toMatchObject({
        code: "NotConnected",
      });
    });

    it("successfully sends XLM", async () => {
      const sender = Keypair.random().publicKey();
      const destination = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address: sender });
      const provider = new LynxxWalletProvider();
      await provider.connect();

      // Mock stellar-sdk functions
      const mockAccount = new Account(sender, "1");
      loadAccount.mockResolvedValue(mockAccount);
      fetchBaseFee.mockResolvedValue(100);

      // Echo the constructed XDR so fromXDR can parse it successfully
      signTransaction.mockImplementation(async (xdr) => ({ signedTxXdr: xdr }));
      submitTransaction.mockResolvedValue({ hash: "abcd123", successful: true });

      const result = await provider.sendXLM(destination, "10");

      expect(loadAccount).toHaveBeenCalledWith(sender);
      expect(fetchBaseFee).toHaveBeenCalled();
      expect(signTransaction).toHaveBeenCalled();
      expect(submitTransaction).toHaveBeenCalled();

      const submittedTx = submitTransaction.mock.calls[0][0];
      expect(submittedTx.operations).toHaveLength(1);

      const op = submittedTx.operations[0];
      if (op.type !== "payment") {
        throw new Error("Expected payment operation");
      }
      expect(op.destination).toBe(destination);
      expect(op.amount).toBe("10.0000000"); // stellar-sdk adds 7 decimal places internally
      expect(op.asset.isNative()).toBe(true);

      expect(result).toEqual({ hash: "abcd123", success: true });
    });

    it("throws LynxxWalletError if loadAccount fails", async () => {
      const sender = Keypair.random().publicKey();
      const destination = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address: sender });
      const provider = new LynxxWalletProvider();
      await provider.connect();

      loadAccount.mockRejectedValue(new Error("Account not found"));

      await expect(provider.sendXLM(destination, "10")).rejects.toMatchObject({
        code: "WALLET_REQUEST_FAILED",
      });
    });

    it("throws LynxxWalletError if signing fails", async () => {
      const sender = Keypair.random().publicKey();
      const destination = Keypair.random().publicKey();
      authModal.mockResolvedValue({ address: sender });
      const provider = new LynxxWalletProvider();
      await provider.connect();

      const mockAccount = new Account(sender, "1");
      loadAccount.mockResolvedValue(mockAccount);
      fetchBaseFee.mockResolvedValue(100);

      signTransaction.mockRejectedValue(new Error("rejected"));

      await expect(provider.sendXLM(destination, "10")).rejects.toMatchObject({
        code: "SigningRejected", // signTransaction wrapper maps inner errors to SigningRejected, which mapWalletError passes through
      });
    });
  });
});
