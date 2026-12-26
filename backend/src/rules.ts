// Treasury rules R0–R11 (spec section 16). Pure: takes the proposed tx, the simulator's report,
// the policy and the spending summary; returns allow/block with EVERY failing reason.
// Anything missing, unreadable or unexpected → block (fail closed).
import { getAddress, zeroAddress, type Address } from "viem";
import type { Policy } from "./policy.js";
import { tokenToMicroUsd, weiToMicroUsd } from "./policy.js";
import { checkAllowlist, checkDailyCap, checkPerTxCap, checkRate, fmtUsd, type Reason } from "./rules-core.js";
import type { SafeTx } from "./safe.js";
import type { SimResult, StorageChange } from "./simulate.js";

export type LedgerSummary = { spent24hMicroUsd: bigint; txCountLastHour: number };

export type RuleInput = {
  safe: Address;
  guard: Address;
  tx: SafeTx;
  realNonce: bigint | null;      // Safe nonce on the REAL chain (null = could not read)
  sim: SimResult;
  policy: Policy;
  ledger: LedgerSummary | null;  // null = spending history unavailable
};

export type ConfigFlags = {
  singleton: boolean; owners: boolean; threshold: boolean; guard: boolean; modules: boolean; fallbackHandler: boolean;
};

export type Decision = {
  decision: "allow" | "block";
  reasons: Reason[];
  outflowMicroUsd: bigint | null;   // priced outflow of this tx (null if the simulation didn't work)
  configChanges: ConfigFlags;
};

const noFlags = (): ConfigFlags => ({ singleton: false, owners: false, threshold: false, guard: false, modules: false, fallbackHandler: false });

/** Which rule a changed Safe slot violates, and how to describe it. */
function classifySafeSlot(c: StorageChange): { rule: string; flag: keyof ConfigFlags | null; what: string } {
  const l = c.label ?? "";
  if (l === "singleton") return { rule: "R3", flag: "singleton", what: "slot 0 (singleton / implementation)" };
  if (l === "threshold") return { rule: "R4", flag: "threshold", what: "threshold" };
  if (l === "ownerCount" || l.startsWith("owners[")) return { rule: "R4", flag: "owners", what: `owners (${l})` };
  if (l === "guard") return { rule: "R5", flag: "guard", what: "guard" };
  if (l.startsWith("modules[")) return { rule: "R5", flag: "modules", what: `modules (${l})` };
  if (l === "fallbackHandler") return { rule: "R5", flag: "fallbackHandler", what: "fallback handler" };
  if (l) return { rule: "R3", flag: null, what: l };
  return { rule: "R3", flag: null, what: `unknown slot ${c.slot}` };
}

export function evaluate(input: RuleInput): Decision {
  try {
    return evaluateInner(input);
  } catch (e) {
    return {
      decision: "block",
      reasons: [{ rule: "R1", message: `internal error while checking rules: ${(e as Error).message}` }],
      outflowMicroUsd: null, configChanges: noFlags(),
    };
  }
}

function evaluateInner({ safe, guard, tx, realNonce, sim, policy, ledger }: RuleInput): Decision {
  const reasons: Reason[] = [];
  const flags = noFlags();
  safe = getAddress(safe); guard = getAddress(guard);
  const to = getAddress(tx.to);

  // R0: decoded fields (A5, A8).
  if (tx.operation !== 0 && tx.operation !== 1) reasons.push({ rule: "R0", message: `operation ${tx.operation} is not CALL (0) or DELEGATECALL (1)` });
  if (tx.safeTxGas !== 0n || tx.baseGas !== 0n || tx.gasPrice !== 0n)
    reasons.push({ rule: "R0", message: "safeTxGas, baseGas and gasPrice must be 0 (gas refunds are not allowed)" });
  if (getAddress(tx.gasToken) !== zeroAddress || getAddress(tx.refundReceiver) !== zeroAddress)
    reasons.push({ rule: "R0", message: "gasToken and refundReceiver must be the zero address" });
  if (realNonce === null) reasons.push({ rule: "R0", message: "could not read the Safe's nonce on the real chain" });
  else if (tx.nonce !== realNonce) reasons.push({ rule: "R0", message: `tx nonce ${tx.nonce} ≠ Safe nonce ${realNonce} on the real chain` });

  // R2: delegatecall target allowlist (decoded).
  if (tx.operation === 1 && !policy.allowedDelegatecallTargets.has(to))
    reasons.push({ rule: "R2", message: `DELEGATECALL to ${to}, which is not an allowed delegatecall target` });

  // R11 (decoded part): never let a /check'd tx address the guard (A3.2).
  if (to === guard) reasons.push({ rule: "R11", message: "transaction is addressed to the GorgetGuard itself" });

  // R1: the simulation must have worked.
  if (!sim.ok) {
    reasons.push({ rule: "R1", message: `simulation unavailable: ${sim.error}` });
    return { decision: "block", reasons, outflowMicroUsd: null, configChanges: flags };
  }
  if (!sim.executed) reasons.push({ rule: "R1", message: `transaction would fail: ${sim.revertReason ?? "unknown reason"}` });
  for (const u of sim.unsupported) reasons.push({ rule: "R1", message: `simulation could not account for: ${u}` });
  for (const a of sim.codeChanges) reasons.push({ rule: "R1", message: `contract code created or changed at ${a} (not supported)` });

  // R3–R5: no Safe storage change except nonce + 1 (A6).
  for (const c of sim.storageChanges.filter((c) => c.address === safe)) {
    if (c.label === "nonce") {
      if (BigInt(c.after) !== BigInt(c.before) + 1n) reasons.push({ rule: "R3", message: `nonce changed unexpectedly (${BigInt(c.before)} → ${BigInt(c.after)})` });
      continue;
    }
    const k = classifySafeSlot(c);
    if (k.flag) flags[k.flag] = true;
    reasons.push({ rule: k.rule, message: `transaction changes the Safe's ${k.what}` });
  }

  // R11 (storage part): the guard may only lose this tx's own approval.
  for (const c of sim.storageChanges.filter((c) => c.address === guard)) {
    if (c.label === "approvals[thisTx]" && BigInt(c.after) === 0n) continue;
    reasons.push({ rule: "R11", message: `transaction changes GorgetGuard storage (${c.label ?? `slot ${c.slot}`})` });
  }

  // Outflows (A4): ETH from the call trace, tokens from Transfer logs.
  const recipients: Address[] = [];
  let outflow = 0n;
  for (const m of sim.ethOut) {
    if (m.to === safe) continue;
    recipients.push(m.to);
    outflow += weiToMicroUsd(m.value, policy);
  }
  for (const t of sim.tokenTransfers.filter((t) => t.from === safe && t.to !== safe)) {
    recipients.push(t.to);
    if (t.standard !== "erc20") { reasons.push({ rule: "R7", message: `NFT transfer of ${t.token} is not supported` }); continue; }
    const info = policy.tokens.get(t.token);
    if (!info) { reasons.push({ rule: "R7", message: `outflow of token ${t.token}, which is not in the policy (cannot be priced)` }); continue; }
    outflow += tokenToMicroUsd(t.value, info);
  }

  // R6: every recipient allowlisted.
  reasons.push(...checkAllowlist("R6", "Recipient", recipients, policy.allowedRecipients));
  // R7: per-tx cap.
  reasons.push(...checkPerTxCap("R7", outflow, policy.maxPerTxMicroUsd));
  // R8 / R9: spending history.
  if (!ledger) {
    reasons.push({ rule: "R8", message: "spending history unavailable" });
    reasons.push({ rule: "R9", message: "spending history unavailable" });
  } else {
    reasons.push(...checkDailyCap("R8", ledger.spent24hMicroUsd, outflow, policy.dailyCapMicroUsd));
    reasons.push(...checkRate("R9", ledger.txCountLastHour, policy.maxTxPerHour));
  }

  // R10: token approvals granted by the Safe (A2).
  const allowance = (token: Address, v: bigint) => `allowance of ${policy.tokens.has(token) ? fmtUsd(tokenToMicroUsd(v, policy.tokens.get(token)!)) : `${v} units`}`;
  for (const a of sim.approvals) {
    const granting = a.kind === "approvalForAll" ? a.approved : a.value > 0n;
    if (granting && !policy.allowedSpenders.has(a.spender)) {
      const what = a.kind === "approvalForAll" ? "approval for all tokens"
        : a.kind === "permit2" ? `${allowance(a.token, a.value)} via Permit2`
        : a.standard === "erc721" ? `approval for NFT #${a.value}` : allowance(a.token, a.value);
      reasons.push({ rule: "R10", message: `Safe grants ${a.spender} an ${what} on ${a.token}; spender not allowed` });
    }
  }
  // R14 (Step 40): no unlimited approval, even to an allowed spender. Unlimited = ERC-20 amount >= 2^255, Permit2
  // amount >= 2^159 (covers type(uint160).max), or ApprovalForAll. With maxApprovalUsd, a larger priced allowance is
  // blocked too, and an unpriced one can't be checked, so it is blocked (fail closed).
  for (const a of sim.approvals) {
    if (a.kind === "approvalForAll") {
      if (a.approved) reasons.push({ rule: "R14", message: `Safe grants ${a.spender} approval for all tokens on ${a.token}` });
      continue;
    }
    if (a.kind === "approval" && a.standard === "erc721") continue; // one NFT
    const limit = a.kind === "permit2" ? 1n << 159n : 1n << 255n;
    if (a.value >= limit) reasons.push({ rule: "R14", message: `Safe grants ${a.spender} an unlimited allowance on ${a.token}` });
    else if (policy.maxApprovalMicroUsd !== null && a.value > 0n) {
      const info = policy.tokens.get(a.token);
      if (!info) reasons.push({ rule: "R14", message: `Safe grants ${a.spender} an allowance on ${a.token}, which has no price, so it can't be checked against the cap` });
      else if (tokenToMicroUsd(a.value, info) > policy.maxApprovalMicroUsd) {
        reasons.push({ rule: "R14", message: `Safe grants ${a.spender} an allowance of ${fmtUsd(tokenToMicroUsd(a.value, info))} on ${a.token}, above the cap ${fmtUsd(policy.maxApprovalMicroUsd)}` });
      }
    }
  }

  return { decision: reasons.length ? "block" : "allow", reasons, outflowMicroUsd: outflow, configChanges: flags };
}
