// ════════════════════════════════════════════════════════════════
//  LynxX Escrow — Soroban client for contracts/escrow
//
//  One deployed contract holds many escrows. Each escrow is created
//  with `create_escrow(...)` (returns a u64 id) and funded with
//  `deposit(id)`. Create + deposit are submitted as a single
//  transaction so the user signs once and the two ops are atomic.
// ════════════════════════════════════════════════════════════════
import {
  rpc,
  Contract,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  Account,
  Address,
  StrKey,
  nativeToScVal,
  scValToNative,
} from "@stellar/stellar-sdk";
import { kit, connectWallet } from "../components/Wallet";
import { toStroops, fromStroops } from "./stellar";

export const SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";

/** Native XLM Stellar Asset Contract on Testnet. */
export const NATIVE_XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/**
 * Escrow contract id. Set NEXT_PUBLIC_ESCROW_CONTRACT_ID after deploying
 * `contracts/escrow`. There is intentionally no hardcoded fallback — the old
 * value pointed at the fund contract and silently produced failing txs.
 */
export const DEFAULT_ESCROW_CONTRACT_ID =
  process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID || "";

export const servers = {
  getRpcServer: () => new rpc.Server(SOROBAN_RPC_URL),
  getHorizonServer: () => new Horizon.Server(HORIZON_URL),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function requireContractId(contractId) {
  const id = contractId || DEFAULT_ESCROW_CONTRACT_ID;
  if (!id) {
    throw new Error(
      "Escrow contract is not configured. Set NEXT_PUBLIC_ESCROW_CONTRACT_ID."
    );
  }
  return id;
}

/** Map a user-facing token label to an on-chain asset contract address. */
function resolveTokenAddress(token) {
  if (!token) return NATIVE_XLM_SAC;
  const configured = {
    USDC: process.env.NEXT_PUBLIC_USDC_SAC_ID,
    EURC: process.env.NEXT_PUBLIC_EURC_SAC_ID,
  }[String(token).toUpperCase()];
  if (configured && StrKey.isValidContract(configured)) return configured;
  if (typeof token === "string" && StrKey.isValidContract(token)) return token;
  const upper = String(token).toUpperCase();
  if (upper === "XLM" || upper === "NATIVE") return NATIVE_XLM_SAC;
  throw new Error(
    `Unsupported escrow asset "${token}". Configure its token contract ID or use XLM.`
  );
}

/**
 * Request Testnet XLM funds from Stellar Friendbot for an account.
 */
export async function fundWithFriendbot(address) {
  const url = `https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Friendbot failed with status ${res.status}`);
  }
  return res.json();
}

/** Load a funded account, auto-funding via Friendbot on Testnet if needed. */
async function loadAccountWithFunding(address, onStateChange) {
  const horizon = servers.getHorizonServer();
  try {
    return await horizon.loadAccount(address);
  } catch {
    onStateChange({
      step: "funding",
      message: "Account unfunded. Funding via Stellar Friendbot...",
    });
    try {
      await fundWithFriendbot(address);
      await sleep(1500);
      return await horizon.loadAccount(address);
    } catch {
      throw new Error(
        `Account ${address.slice(0, 6)}...${address.slice(-4)} is unfunded on Testnet. Click 'Fund with Friendbot' to request testnet XLM.`
      );
    }
  }
}

/**
 * Poll a submitted transaction until it is confirmed. Throws on FAILED or
 * timeout — the previous version swallowed the FAILED branch inside its own
 * try/catch and reported success for reverted transactions.
 */
async function waitForConfirmation(rpcServer, hash, { attempts = 30, intervalMs = 1000 } = {}) {
  for (let i = 0; i < attempts; i++) {
    let res;
    try {
      res = await rpcServer.getTransaction(hash);
    } catch {
      await sleep(intervalMs);
      continue;
    }
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(
        "The transaction was rejected on-chain. Check the escrow terms and your balance."
      );
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for confirmation of ${hash.slice(0, 10)}…`
  );
}

/** Build, simulate, sign and submit a transaction with the given operations. */
async function submitOperations({
  rpcServer,
  sourceAddress,
  operations,
  onStateChange,
  signMessage = "Please approve the transaction in your wallet...",
}) {
  const account = await loadAccountWithFunding(sourceAddress, onStateChange);

  let builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of operations) builder = builder.addOperation(op);
  const tx = builder.setTimeout(60).build();

  onStateChange({ step: "simulating", message: "Simulating transaction..." });
  let prepared;
  try {
    prepared = await rpcServer.prepareTransaction(tx);
  } catch (e) {
    throw new Error(
      `Simulation failed: ${e?.message || "the contract rejected this call."}`
    );
  }

  onStateChange({ step: "signing", message: signMessage });
  const { signedTxXdr } = await kit.signTransaction(prepared.toXDR(), {
    networkPassphrase: Networks.TESTNET,
    address: sourceAddress,
  });
  if (!signedTxXdr) {
    throw new Error("Transaction signing was cancelled or rejected by user.");
  }

  onStateChange({ step: "submitting", message: "Submitting to Soroban RPC..." });
  const signed = TransactionBuilder.fromXDR(signedTxXdr, Networks.TESTNET);
  const sent = await rpcServer.sendTransaction(signed);

  if (sent.status === "ERROR") {
    throw new Error("The network rejected the transaction.");
  }

  const confirmed = await waitForConfirmation(rpcServer, sent.hash);
  return { hash: sent.hash, returnValue: confirmed.returnValue };
}

/**
 * Create and fund an escrow in one transaction.
 *
 * @param {Object} params
 * @param {string} [params.senderAddress]
 * @param {string} [params.contractId]
 * @param {string} [params.token]      "XLM" or a token contract address
 * @param {number}  params.amount      Amount in XLM
 * @param {string}  params.recipient   Receiver Stellar address
 * @param {string} [params.title]
 * @param {string} [params.releaseCondition]
 * @param {number|null} [params.timelockDays]
 * @param {number|null} [params.inspectionDays]
 * @param {(state: object) => void} [params.onStateChange]
 */
export async function submitEscrowDeposit({
  senderAddress,
  contractId,
  token = "XLM",
  amount,
  recipient,
  title = "",
  releaseCondition = "manual",
  timelockDays = null,
  inspectionDays = null,
  onStateChange = () => {},
}) {
  try {
    let activeAddress = senderAddress;
    if (!activeAddress) {
      onStateChange({ step: "connecting", message: "Connecting Stellar wallet..." });
      activeAddress = await connectWallet();
    }
    if (!activeAddress) {
      throw new Error("Wallet connection required to deposit into escrow.");
    }
    if (!recipient) {
      throw new Error("A recipient address is required.");
    }
    const amountNum = Number(amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new Error("Enter an escrow amount greater than zero.");
    }

    const targetContractId = requireContractId(contractId);
    const tokenAddress = resolveTokenAddress(token);
    const rpcServer = servers.getRpcServer();
    const contract = new Contract(targetContractId);

    onStateChange({ step: "simulating", message: "Preparing escrow transaction..." });


    const timeLock = timelockDays
      ? BigInt(Math.floor(Date.now() / 1000) + Math.floor(Number(timelockDays) * 86400))
      : 0n;

    const createOp = contract.call(
      "create_and_deposit",
      new Address(activeAddress).toScVal(),
      new Address(recipient).toScVal(),
      new Address(tokenAddress).toScVal(),
      nativeToScVal(toStroops(amount), { type: "i128" }),
      nativeToScVal(timeLock, { type: "u64" })
    );

    const { hash: txHash, returnValue } = await submitOperations({
      rpcServer,
      sourceAddress: activeAddress,
      operations: [createOp],
      onStateChange,
      signMessage: "Please approve the escrow deposit in your wallet...",
    });

    if (!returnValue) throw new Error(`Escrow confirmed in ${txHash}, but its ID was unavailable. Check the transaction on the explorer.`);
    const escrowId = String(scValToNative(returnValue));

    const result = {
      success: true,
      escrowId,
      senderAddress: activeAddress,
      contractId: targetContractId,
      txHash,
      token,
      amount: amountNum,
      recipient,
      title,
      releaseCondition,
      timelockDays,
      inspectionDays,
      createdAt: new Date().toISOString(),
    };

    onStateChange({ step: "success", message: "Escrow deposit confirmed on Soroban!", result });
    return result;
  } catch (error) {
    onStateChange({
      step: "error",
      message: error?.message || "Failed to submit escrow deposit.",
      error,
    });
    throw error;
  }
}

/**
 * Release escrowed funds to the receiver.
 * @param {Object} params
 * @param {string | number} params.escrowId
 * @param {string} [params.recipientAddress]
 * @param {string} [params.contractId]
 * @param {(state: object) => void} [params.onStateChange]
 */
export async function submitEscrowRelease({
  escrowId,
  recipientAddress,
  contractId,
  onStateChange = () => {},
}) {
  try {
    if (escrowId === undefined || escrowId === null) {
      throw new Error("An escrow id is required to release funds.");
    }

    let activeAddress = recipientAddress;
    if (!activeAddress) {
      onStateChange({ step: "connecting", message: "Connecting Stellar wallet..." });
      activeAddress = await connectWallet();
    }
    if (!activeAddress) {
      throw new Error("Wallet connection required to claim escrowed funds.");
    }

    const targetContractId = requireContractId(contractId);
    const rpcServer = servers.getRpcServer();
    const contract = new Contract(targetContractId);

    const { hash: txHash } = await submitOperations({
      rpcServer,
      sourceAddress: activeAddress,
      operations: [
        contract.call("release", nativeToScVal(BigInt(escrowId), { type: "u64" })),
      ],
      onStateChange,
      signMessage: "Please approve the release transaction in your wallet...",
    });

    const result = {
      success: true,
      escrowId,
      recipientAddress: activeAddress,
      contractId: targetContractId,
      txHash,
      claimedAt: new Date().toISOString(),
    };

    onStateChange({ step: "success", message: "Escrow funds released!", result });
    return result;
  } catch (error) {
    onStateChange({
      step: "error",
      message: error?.message || "Failed to release escrow funds.",
      error,
    });
    throw error;
  }
}

/**
 * Reclaim escrowed funds back to the sender.
 * @param {Object} params
 * @param {string | number} params.escrowId
 * @param {string} [params.senderAddress]
 * @param {string} [params.contractId]
 * @param {(state: object) => void} [params.onStateChange]
 */
export async function submitEscrowRefund({
  escrowId,
  senderAddress,
  contractId,
  onStateChange = () => {},
}) {
  try {
    if (escrowId === undefined || escrowId === null) {
      throw new Error("An escrow id is required to refund.");
    }

    let activeAddress = senderAddress;
    if (!activeAddress) {
      onStateChange({ step: "connecting", message: "Connecting Stellar wallet..." });
      activeAddress = await connectWallet();
    }
    if (!activeAddress) {
      throw new Error("Wallet connection required to refund an escrow.");
    }

    const targetContractId = requireContractId(contractId);
    const rpcServer = servers.getRpcServer();
    const contract = new Contract(targetContractId);

    const { hash: txHash } = await submitOperations({
      rpcServer,
      sourceAddress: activeAddress,
      operations: [
        contract.call("refund", nativeToScVal(BigInt(escrowId), { type: "u64" })),
      ],
      onStateChange,
      signMessage: "Please approve the refund transaction in your wallet...",
    });

    const result = {
      success: true,
      escrowId,
      senderAddress: activeAddress,
      contractId: targetContractId,
      txHash,
      refundedAt: new Date().toISOString(),
    };

    onStateChange({ step: "success", message: "Escrow refunded to sender.", result });
    return result;
  } catch (error) {
    onStateChange({
      step: "error",
      message: error?.message || "Failed to refund escrow.",
      error,
    });
    throw error;
  }
}

/** Read a single escrow by id. Returns null if it does not exist. */
export async function getEscrow(escrowId, contractId) {
  const targetContractId = requireContractId(contractId);
  const rpcServer = servers.getRpcServer();
  const contract = new Contract(targetContractId);

  const tx = new TransactionBuilder(new Account("GBH2MIGQ3TA7WWADXM6UIBJ7I73NRS7BVUX324JFC4VTFZXIPWPZLYSO", "0"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call("get_escrow", nativeToScVal(BigInt(escrowId), { type: "u64" }))
    )
    .setTimeout(30)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return null;
  const native = scValToNative(sim.result.retval);
  if (!native) return null;

  return {
    id: Number(native.id),
    sender: native.sender,
    receiver: native.receiver,
    token: native.token,
    amount: fromStroops(native.amount),
    timeLock: Number(native.time_lock),
    status: native.status, // "Created" | "Locked" | "Released" | "Refunded"
    createdAt: Number(native.created_at),
  };
}
