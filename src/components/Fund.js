// ════════════════════════════════════════════════════════════════
//  StellarFund — Soroban crowdfunding contract client
// ════════════════════════════════════════════════════════════════
import {
    rpc,
    Contract,
    Account,
    Address,
    TransactionBuilder,
    Networks,
    BASE_FEE,
    nativeToScVal,
    scValToNative,
} from "@stellar/stellar-sdk";
import { fetchBalance, kit } from "./Wallet";
import { toStroops, fromStroops, tierName } from "../lib/stellar";

// ── Deployment constants (Testnet) ──
export const CONTRACT_ID =
    process.env.NEXT_PUBLIC_FUND_CONTRACT_ID ||
    "CCIYIE3WDF5EEC4DL25JR2O4SAV2G3USARIBMCLWPIFQVUOIVDEN5FWI";

// Companion DonorBadge contract. Set NEXT_PUBLIC_BADGE_ID after deploying the
// badge contract and calling fund.set_badge(<BADGE_ID>). When empty, tiers
// read as "None" — the on-chain award still happens.
export const BADGE_ID = process.env.NEXT_PUBLIC_BADGE_ID || "";

const RPC_URL = "https://soroban-testnet.stellar.org";

// A funded account is needed as the *source* for read-only simulations.
const READ_SOURCE = "GBH2MIGQ3TA7WWADXM6UIBJ7I73NRS7BVUX324JFC4VTFZXIPWPZLYSO";

const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A typed error so the UI can branch on `code` and show friendly copy. */
export class FundError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/**
 * Contract error codes → friendly copy. Must match `enum Error` in
 * contract/contracts/fund/src/lib.rs.
 */
const CONTRACT_ERRORS = {
    1: ["ZeroAmount", "Enter a donation amount greater than zero."],
    2: ["CampaignClosed", "This campaign has reached its goal and is now closed."],
    3: ["NothingRaised", "There is nothing to withdraw yet."],
    4: ["CampaignExpired", "This campaign has passed its deadline."],
    5: ["CampaignNotExpired", "Refunds are only available after the campaign deadline."],
    6: ["NoContribution", "This address has no contribution to refund."],
    7: ["MilestoneNotReached", "No new milestone has been reached yet."],
    9: ["GoalNotReached", "Withdrawals require the campaign goal to be reached."],
    8: ["InsufficientContractBalance", "The contract doesn't hold enough XLM to complete this withdrawal."],
};

/**
 * Map a failed simulation / contract error to a friendly FundError.
 * Extracts the numeric code with a regex — the old substring check treated
 * `#10` as `#1` and reported every error as "amount must be > 0".
 */
function mapContractError(e) {
    const msg = String(e?.message || e || "");
    const match = msg.match(/#(\d+)/);
    if (match) {
        const code = Number(match[1]);
        const hit = CONTRACT_ERRORS[code];
        if (hit) return new FundError(hit[0], hit[1]);
        // Stellar Asset Contract errors in the 9–13 range are balance/trustline
        // failures (insufficient funds, missing trustline, etc.).
        if (code >= 9 && code <= 13) {
            return new FundError(
                "InsufficientBalance",
                "Your wallet doesn't have enough XLM for this transaction."
            );
        }
    }
    if (/insufficient|balance|trustline|underfunded/i.test(msg)) {
        return new FundError(
            "InsufficientBalance",
            "Your wallet doesn't have enough XLM for this transaction."
        );
    }
    return new FundError(
        "SimFailed",
        "Could not simulate the transaction. The campaign may be closed or your balance too low."
    );
}

// ── Read a view method via simulation (no fee, no signature) ──
async function readMethod(method, args = [], contractId = CONTRACT_ID) {
    const source = new Account(READ_SOURCE, "0");
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(source, {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
    })
        .addOperation(contract.call(method, ...args))
        .setTimeout(30)
        .build();

    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
        throw new FundError("ReadFailed", `Failed to read "${method}" from the contract.`);
    }
    return scValToNative(sim.result.retval);
}

/* Fetch the whole campaign snapshot. */
export async function getCampaign() {
    const [goal, raised, donors, closed, deadline, withdrawn] = await Promise.all([
        readMethod("goal"),
        readMethod("raised"),
        readMethod("donors"),
        readMethod("is_closed"),
        readMethod("deadline"),
        readMethod("amount_withdrawn").catch(() => 0),
    ]);
    const goalXlm = fromStroops(goal);
    const raisedXlm = fromStroops(raised);
    return {
        goalXlm,
        raisedXlm,
        donors: Number(donors),
        closed: Boolean(closed),
        deadline: Number(deadline),
        withdrawnXlm: fromStroops(withdrawn),
        progress: goalXlm > 0 ? Math.min((raisedXlm / goalXlm) * 100, 100) : 0,
    };
}

/* Milestone thresholds, in XLM. */
export async function getMilestones() {
    try {
        const raw = await readMethod("milestones");
        return (raw || []).map((m) => fromStroops(m));
    } catch {
        return [];
    }
}

/* Read a donor's loyalty tier from the companion DonorBadge contract. */
export async function getBadgeTier(pk) {
    if (!BADGE_ID) return tierName(0);
    try {
        const t = await readMethod("tier", [new Address(pk).toScVal()], BADGE_ID);
        return tierName(Number(t));
    } catch {
        return tierName(0);
    }
}

/* How much a given address has contributed so far (in XLM). */
export async function getMyContribution(pk) {
    try {
        const c = await readMethod("contribution", [new Address(pk).toScVal()]);
        return fromStroops(c);
    } catch {
        return 0;
    }
}

/* Stream recent on-chain Donated events into a live activity feed. */
export async function getRecentDonations(limit = 6) {
    try {
        const latest = await server.getLatestLedger();
        const startLedger = Math.max(latest.sequence - 8000, 1);
        const res = await server.getEvents({
            startLedger,
            filters: [{ type: "contract", contractIds: [CONTRACT_ID] }],
            limit: 100,
        });
        const donations = [];
        for (const ev of res.events || []) {
            const topics = (ev.topic || []).map((t) => scValToNative(t));
            if (topics[0] !== "donated") continue;
            const value = scValToNative(ev.value); // { amount, total }
            donations.push({
                from: topics[1],
                amount: fromStroops(value.amount),
                ledger: ev.ledger,
            });
        }
        return donations.reverse().slice(0, limit);
    } catch (e) {
        console.warn("getRecentDonations failed:", e);
        return [];
    }
}

/** Sign + submit a contract call and wait for confirmation. */
async function invokeContract({ sourcePk, method, args, signMessage }) {
    const contract = new Contract(CONTRACT_ID);
    const account = await server.getAccount(sourcePk);

    const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
    })
        .addOperation(contract.call(method, ...args))
        .setTimeout(60)
        .build();

    let prepared;
    try {
        prepared = await server.prepareTransaction(tx);
    } catch (e) {
        throw mapContractError(e);
    }

    let signedTxXdr;
    try {
        const result = await kit.signTransaction(prepared.toXDR(), {
            networkPassphrase: Networks.TESTNET,
            address: sourcePk,
        });
        if (!result.signedTxXdr) throw new Error("Rejected");
        signedTxXdr = result.signedTxXdr;
    } catch {
        throw new FundError("Rejected", "You rejected the transaction in the wallet.");
    }

    const signed = TransactionBuilder.fromXDR(signedTxXdr, Networks.TESTNET);
    const sent = await server.sendTransaction(signed);
    if (sent.status === "ERROR") {
        throw new FundError("SubmitFailed", "The network rejected the transaction.");
    }

    let result = await server.getTransaction(sent.hash);
    let tries = 0;
    while (result.status === "NOT_FOUND" && tries < 30) {
        await sleep(1000);
        result = await server.getTransaction(sent.hash);
        tries++;
    }

    if (result.status !== "SUCCESS") {
        throw new FundError("Failed", "Transaction failed to confirm on the network.");
    }
    return sent.hash;
}

/* Donate `xlmAmount` XLM to the campaign. Returns the tx hash on success. */
export async function donate(donorPk, xlmAmount) {
    const amount = parseFloat(xlmAmount);
    if (!amount || amount <= 0) {
        throw new FundError("ZeroAmount", "Enter a donation amount greater than zero.");
    }
    if (!donorPk) {
        throw new FundError("WalletNotFound", "Wallet not connected.");
    }

    const balance = parseFloat(await fetchBalance(donorPk));
    if (amount > balance - 0.5) {
        throw new FundError(
            "InsufficientBalance",
            `Insufficient balance. You have ${balance.toFixed(2)} XLM; leave some for network fees.`
        );
    }

    const stroops = toStroops(amount);
    return invokeContract({
        sourcePk: donorPk,
        method: "donate",
        args: [new Address(donorPk).toScVal(), nativeToScVal(stroops, { type: "i128" })],
        signMessage: "Sign the donation in your wallet",
    });
}

/* Owner: withdraw the amount unlocked by the highest milestone reached. */
export async function withdrawMilestone(ownerPk) {
    if (!ownerPk) throw new FundError("WalletNotFound", "Wallet not connected.");
    return invokeContract({
        sourcePk: ownerPk,
        method: "withdraw_milestone",
        args: [],
        signMessage: "Sign the milestone withdrawal",
    });
}

/* Owner: withdraw the entire remaining contract balance. */
export async function withdraw(ownerPk) {
    if (!ownerPk) throw new FundError("WalletNotFound", "Wallet not connected.");
    return invokeContract({
        sourcePk: ownerPk,
        method: "withdraw",
        args: [],
        signMessage: "Sign the withdrawal",
    });
}

/* Donor: reclaim a contribution after a failed campaign's deadline. */
export async function refund(donorPk) {
    if (!donorPk) throw new FundError("WalletNotFound", "Wallet not connected.");
    return invokeContract({
        sourcePk: donorPk,
        method: "refund",
        args: [new Address(donorPk).toScVal()],
        signMessage: "Sign the refund",
    });
}

export { fromStroops };
