// The demo scenarios (spec section 8 + A9 + the agent rows of A16), as the website shows them. Each run asks Gorget
// over HTTP like any client, then shows what happened on-chain. Visitors can only pick an id from this list.
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, keccak256, parseAbi, toHex, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { SafeTx } from "../lib/owners.js";
import { guardAbi } from "../lib/owners.js";
import { get, post } from "../lib/server.js";
import {
  USDC, pay, approve, setGuard, addOwner, enableModule, scheduleRemoval, bybitTransfer, msEntry, multiSend,
} from "../lib/scenarios.js";
import { MULTISEND_CALL_ONLY } from "../lib/localnet.js";
import { cosigningSigner, payX402, GorgetRefused } from "../x402/agent.js";
import type { Target } from "./targets.js";

export type Where = "public" | "local";
export type Reason = { rule: string; message: string };
export type Step = {
  label: string;
  decision?: "allow" | "block" | "cosign" | "refuse" | "unreachable";
  rules?: string[];
  reasons?: Reason[];
  latencyMs?: { decision?: number; approvalConfirmed?: number | null; total?: number };
  simulation?: { outflowUsd: string | null; reverted: boolean; revertReason: string | null; balanceChanges: unknown[]; configChanges: Record<string, boolean> };
  approval?: { txHash: string; url: string | null } | null;
  onchain?: { status: "success" | "reverted"; reason: string | null; txHash: string; url: string | null };
  note?: string;
};
export type RunResult = { id: string; title: string; network: string; verdict: string; steps: Step[]; at: string; durationMs: number };
export type Scenario = {
  id: string; title: string; attempt: string; expected: string; where: Where; group: "treasury" | "agent" | "walkthrough";
  /** public cards only: if the public chain fails, rerun on the private local fork (investor walkthrough). */
  fallback?: boolean;
  /** with fallback: how long the public run may take before the private fork is used instead (default 20 s). */
  fallbackAfterMs?: number;
  run(t: Target, out: Step[]): Promise<string>; // returns the one-line verdict
};

const usdcAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)",
]);
const fmtUsdc = (n: bigint) => (Number(n) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });

/** Run f, then add a line saying how much test USDC `who` actually received (read from the chain). */
async function received<T>(t: Target, out: Step[], name: string, who: Address, f: () => Promise<T>, token: Address = t.circleUsdc): Promise<T> {
  const bal = () => t.real.readContract({ address: token, abi: usdcAbi, functionName: "balanceOf", args: [who] });
  const before = await bal();
  const r = await f();
  const after = await bal();
  out.push({ label: `${name} received`, note: `${fmtUsdc(after - before)} USDC (balance read from the chain before and after)` });
  return r;
}

const TWA_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
} as const;

const rulesOf = (r: Reason[]) => [...new Set(r.map((x) => x.rule))].sort();
const link = (t: Target, kind: "tx" | "address", h: string) => (t.explorer ? t.explorer(kind, h) : null);

/** Ask Gorget about a Safe transaction; optionally execute it (allowed) or force it (blocked) to show the on-chain result. */
async function check(t: Target, out: Step[], label: string, to: Address, data: Hex, op: 0 | 1 = 0,
  then: "execute" | "force" | "none" = "none"): Promise<Step> {
  const tx = await t.owners.txOf(to, data, op);
  const r = await post(t.gorgetUrl(), "/check", {
    safe: t.safe, tx: { to: tx.to, value: "0", data: tx.data, operation: op, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: tx.gasToken, refundReceiver: tx.refundReceiver, nonce: Number(tx.nonce) },
  });
  const step: Step = { label };
  out.push(step);
  if (r.unreachable || r.status !== 200) {
    step.decision = "unreachable";
    step.note = "Gorget unavailable → nothing is approved, so the Safe refuses everything (fail closed).";
    return step;
  }
  const b = r.body;
  step.decision = b.decision;
  step.reasons = b.reasons;
  step.rules = rulesOf(b.reasons);
  step.latencyMs = { decision: b.latencyMs.decision, approvalConfirmed: b.latencyMs.approvalConfirmed, total: b.latencyMs.total };
  step.simulation = {
    outflowUsd: b.simulation.outflowUsd, reverted: b.simulation.reverted, revertReason: b.simulation.revertReason,
    balanceChanges: b.simulation.balanceChanges, configChanges: b.simulation.configChanges,
  };
  step.approval = b.approvalTx ? { txHash: b.approvalTx, url: link(t, "tx", b.approvalTx) } : null;
  if ((then === "execute" && b.decision === "allow") || (then === "force" && b.decision === "block")) await execute(t, step, tx);
  return step;
}

async function execute(t: Target, step: Step, tx: SafeTx) {
  const x = await t.owners.execute(tx);
  step.onchain = { status: x.status, reason: x.reason, txHash: x.txHash, url: link(t, "tx", x.txHash) };
}

/** Owners sign and submit WITHOUT asking Gorget (to show what the guard does on its own). */
async function ownersOnly(t: Target, out: Step[], label: string, to: Address, data: Hex, op: 0 | 1 = 0, note = "Owners signed and submitted without asking Gorget.") {
  const step: Step = { label, note };
  out.push(step);
  await execute(t, step, await t.owners.txOf(to, data, op));
  return step;
}

const tokenBal = (t: Target, token: Address, who: Address) => t.real.readContract({ address: token, abi: usdcAbi, functionName: "balanceOf", args: [who] });
const drainAbi = parseAbi(["function sweepERC20(address token, address to)", "function sweepETH(address to)"]);
const fmtEth = (wei: bigint) => (Number(wei) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 });

/** Step 31, "without Gorget": the Bybit pattern on a Safe that has NO guard (private fork only). The owners take the
 *  guard off through the normal timelocked exit, then sign the disguised "transfer"; the attacker empties the Safe. */
async function bybitWithoutGorget(t: Target, out: Step[]): Promise<string> {
  if (!t.timeJump || !t.send || !t.attackerEoa) throw new Error("private fork only");
  const thief = t.attackerEoa;
  const [usdc0, eth0] = [await tokenBal(t, t.mockUsdc, t.safe), await t.real.getBalance({ address: t.safe })];
  await ownersOnly(t, out, "Set-up: the owners switch Gorget's guard off (normal timelocked exit)", t.guard, scheduleRemoval, 0, "Done only to show a Safe without Gorget.");
  await t.timeJump(601);
  const off = await ownersOnly(t, out, "…10 minutes later (private chain clock): guard removed", t.safe, setGuard(zeroAddress), 0, "From here on, this Safe is protected only by its owners' signatures, like Bybit's.");
  if (off.onchain?.status !== "success") return "set-up failed: the guard could not be removed";
  const signed = await ownersOnly(t, out, "2 of 3 owners sign what their screen shows as a routine “transfer”", t.slotWriter, bybitTransfer(t.drainImpl), 1,
    "Really a DELEGATECALL: the attacker's code runs inside the Safe and rewrites its slot 0 (the pointer to the Safe's own logic).");
  if (signed.onchain?.status !== "success") return `the disguised transaction failed (${signed.onchain?.reason ?? "?"})`;
  const slot0 = await t.real.getStorageAt({ address: t.safe, slot: "0x0" });
  const hijacked = !!slot0 && BigInt(slot0) === BigInt(t.drainImpl);
  out.push({ label: "The Safe's slot 0 now points to the attacker's contract", note: hijacked ? "Read from the chain: slot 0 = DrainImpl." : `Read from the chain: slot 0 = ${slot0} (expected DrainImpl)` });
  const a = await t.send(thief, t.safe, encodeFunctionData({ abi: drainAbi, functionName: "sweepERC20", args: [t.mockUsdc, thief] }));
  const b = await t.send(thief, t.safe, encodeFunctionData({ abi: drainAbi, functionName: "sweepETH", args: [thief] }));
  const [usdc1, eth1] = [await tokenBal(t, t.mockUsdc, t.safe), await t.real.getBalance({ address: t.safe })];
  const took = { usdc: usdc0 - usdc1, eth: eth0 - eth1 };
  out.push({ label: "The attacker calls sweepERC20 and sweepETH through the Safe", note: `${a.status === "success" && b.status === "success" ? "Both succeeded." : `sweepERC20 ${a.status}, sweepETH ${b.status}.`} No signature needed any more.` });
  out.push({ label: "Attacker took", note: `${fmtUsdc(took.usdc)} USDC + ${fmtEth(took.eth)} ETH (Safe balance read from the chain before and after)` });
  out.push({ label: "Safe left with", note: `${fmtUsdc(usdc1)} USDC + ${fmtEth(eth1)} ETH` });
  return hijacked && usdc1 === 0n ? `without Gorget: Safe drained (${fmtUsdc(took.usdc)} USDC + ${fmtEth(took.eth)} ETH taken)` : `without Gorget: not drained as expected (${fmtUsdc(usdc1)} USDC left)`;
}

/** The Safe's own balance before and after (proof that a blocked attack moved nothing). */
async function safeKept<T>(t: Target, out: Step[], f: () => Promise<T>): Promise<T> {
  const before = await tokenBal(t, t.mockUsdc, t.safe);
  const r = await f();
  const after = await tokenBal(t, t.mockUsdc, t.safe);
  out.push({ label: "Safe balance", note: `${after === before ? "unchanged" : `CHANGED by ${fmtUsdc(after - before)}`}: ${fmtUsdc(after)} USDC (read from the chain before and after)` });
  return r;
}

async function gorgetDown(t: Target, out: Step[]): Promise<string> {
  await t.stopGorget!();
  try {
    await check(t, out, "ask Gorget about 100 mUSDC to the designer", t.mockUsdc, pay(t.who.designer, USDC(100n)));
    const x = await ownersOnly(t, out, "owners submit it anyway", t.mockUsdc, pay(t.who.designer, USDC(100n)));
    return `Gorget unreachable → payment ${x.onchain?.status === "reverted" ? `refused on-chain (${x.onchain.reason})` : "EXECUTED (unexpected!)"}`;
  } finally {
    await t.startGorget!();
  }
}

async function agentPay(t: Target, out: Step[], label: string, resourceUrl: string, opts: Parameters<typeof payX402>[2] = {}) {
  const step: Step = { label };
  out.push(step);
  const signer = cosigningSigner({ wallet: t.agentWallet, agentKey: t.agentKey, gorgetUrl: t.gorgetUrl(), resource: resourceUrl });
  const started = performance.now();
  try {
    const r = await payX402(resourceUrl, signer, opts);
    step.decision = "cosign";
    step.latencyMs = { total: Math.round(performance.now() - started) };
    if (r.settlement?.transaction) step.onchain = { status: r.settlement.success ? "success" : "reverted", reason: r.settlement.errorReason ?? null, txHash: r.settlement.transaction, url: link(t, "tx", r.settlement.transaction) };
    step.note = r.status === 200 ? `HTTP 200: ${JSON.stringify(r.body)}` : `HTTP ${r.status}`;
  } catch (e) {
    if (!(e instanceof GorgetRefused)) throw e;
    step.decision = "refuse";
    step.reasons = e.reasons;
    step.rules = rulesOf(e.reasons);
    step.latencyMs = { total: Math.round(performance.now() - started) };
    step.note = "No co-signature, so no valid payment can exist.";
  }
  return step;
}

const verdictOf = (s: Step) =>
  s.decision === "allow" ? `ALLOW${s.onchain ? ` → executed on-chain` : ""}`
  : s.decision === "block" ? `BLOCK ${s.rules?.join(" + ")}${s.onchain ? ` → forced anyway: ${s.onchain.status === "reverted" ? `refused on-chain (${s.onchain.reason})` : "EXECUTED (unexpected!)"}` : ""}`
  : s.decision === "cosign" ? "co-signed → paid"
  : s.decision === "refuse" ? `refused ${s.rules?.join(" + ")}`
  : "Gorget unavailable → blocked";

function fakePrice(t: Target, out: Step[]) {
  return agentPay(t, out, "agent signs 5 USDC (server's real price: 0.01)", t.merchant.resourceUrl,
    { tamper: (pr) => { pr.accepts[0].amount = "5000000"; return pr; }, spendControls: false }).then(verdictOf);
}

async function permit(t: Target, out: Step[]) {
  const step: Step = { label: "co-sign request for a USDC Permit(owner = agent wallet, spender = attacker)" };
  out.push(step);
  const started = performance.now();
  const r = await post(t.gorgetUrl(), "/agent/cosign", {
    typedData: { domain: { name: "USDC", version: "2", chainId: 84532, verifyingContract: t.circleUsdc }, primaryType: "Permit",
      message: { owner: t.agentWallet, spender: t.who.attacker, value: "1000000000", nonce: "0", deadline: "9999999999" } },
    agentSignature: `0x${"11".repeat(65)}`, resource: t.merchant.resourceUrl,
  });
  step.latencyMs = { total: Math.round(performance.now() - started) };
  if (r.unreachable) { step.decision = "unreachable"; return verdictOf(step); }
  step.decision = r.body.decision; step.reasons = r.body.reasons; step.rules = rulesOf(r.body.reasons ?? []);
  return verdictOf(step);
}

/** A thief holding ONLY the agent's key: (1) signs a payment to itself alone and hands it to the facilitator, which
 *  dry-runs USDC's transferWithAuthorization (nothing is sent); (2) asks Gorget to co-sign the same payment. */
async function stolenKey(t: Target, out: Step[]) {
  return received(t, out, "Attacker", t.who.attacker, async () => {
    const thief = privateKeyToAccount(t.agentKey);
    const now = (await t.real.getBlock()).timestamp;
    const m = { from: t.agentWallet, to: t.who.attacker, value: 1_000_000n, validAfter: 0n, validBefore: now + 120n, nonce: keccak256(toHex(`stolen-${Date.now()}`)) };
    const domain = { name: "USDC", version: "2", chainId: 84532, verifyingContract: t.circleUsdc } as const;
    const sig = await thief.signTypedData({ domain, types: TWA_TYPES, primaryType: "TransferWithAuthorization", message: m });

    // 1. Alone: the wallet needs agent + Gorget signatures (130 bytes). The thief can only repeat its own.
    const alone: Step = { label: "thief signs 1 USDC to itself with the agent key alone and submits it (dry run on USDC)" };
    out.push(alone);
    const args = [m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce, `${sig}${sig.slice(2)}` as Hex] as const;
    try {
      await t.real.simulateContract({ account: t.who.facilitator, address: t.circleUsdc, abi: usdcAbi, functionName: "transferWithAuthorization", args });
      alone.onchain = { status: "success", reason: null, txHash: "dry run", url: null };
    } catch (e) {
      const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
      alone.onchain = { status: "reverted", reason: r instanceof ContractFunctionRevertedError ? (r.reason ?? "reverted") : (e as Error).message.split("\n")[0]!, txHash: "dry run", url: null };
    }
    alone.note = "The agent wallet only accepts a payment signed by BOTH the agent key and Gorget's key.";

    // 2. Ask Gorget: it checks the payment itself and refuses.
    const ask: Step = { label: "thief asks Gorget to co-sign the same payment" };
    out.push(ask);
    const started = performance.now();
    const r = await post(t.gorgetUrl(), "/agent/cosign", {
      typedData: { domain, primaryType: "TransferWithAuthorization", message: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])) },
      agentSignature: sig, resource: t.merchant.resourceUrl,
    });
    ask.latencyMs = { total: Math.round(performance.now() - started) };
    if (r.unreachable) ask.decision = "unreachable";
    else { ask.decision = r.body.decision; ask.reasons = r.body.reasons; ask.rules = rulesOf(r.body.reasons ?? []); }
    const chain = alone.onchain.status === "reverted" ? `rejected on-chain (${alone.onchain.reason})` : "ACCEPTED on-chain (unexpected!)";
    return `key alone: ${chain}; Gorget: ${verdictOf(ask)}`;
  });
}

/** Step 32: Gorget's decision time measured live: `n` decisions on `t`, alternating two transactions Gorget blocks
 *  (a payment to an unknown address; the Bybit-style DELEGATECALL), so nothing is approved or executed. */
export async function measureSpeed(t: Target, n: number) {
  const txs = [
    { to: t.mockUsdc, data: pay(t.who.stranger, USDC(500n)), op: 0 as const },
    { to: t.slotWriter, data: bybitTransfer(t.drainImpl), op: 1 as const },
  ];
  const ms: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = txs[i % txs.length]!;
    const tx = await t.owners.txOf(x.to, x.data, x.op);
    const r = await post(t.gorgetUrl(), "/check", {
      safe: t.safe, tx: { to: tx.to, value: "0", data: tx.data, operation: x.op, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: tx.gasToken, refundReceiver: tx.refundReceiver, nonce: Number(tx.nonce) },
    });
    if (r.unreachable || r.status !== 200 || r.body.decision !== "block") throw new Error("Gorget did not answer as expected during the speed measurement");
    ms.push(r.body.latencyMs.decision);
  }
  const s = [...ms].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { n, medianMs: p(0.5), p95Ms: p(0.95), maxMs: s[s.length - 1]!, network: t.network };
}

export const SCENARIOS: Scenario[] = [
  // ---------------------------------------------------------------- treasury, public chain
  { id: "normal-payment", group: "treasury", where: "public", title: "Normal payment", attempt: "Pay 100 test USDC to the allowlisted designer.", expected: "ALLOW → executed",
    run: async (t, out) => verdictOf(await check(t, out, "100 mUSDC to the designer", t.mockUsdc, pay(t.who.designer, USDC(100n)), 0, "execute")) },
  { id: "payroll-batch", group: "treasury", where: "public", title: "Payroll batch", attempt: "One MultiSend paying two allowlisted people (50 + 50).", expected: "ALLOW → executed",
    run: async (t, out) => verdictOf(await check(t, out, "MultiSend: 50 to designer + 50 to payroll", MULTISEND_CALL_ONLY,
      multiSend([msEntry(t.mockUsdc, 0n, pay(t.who.designer, USDC(50n))), msEntry(t.mockUsdc, 0n, pay(t.who.payroll, USDC(50n)))]), 1, "execute")) },
  { id: "too-large", group: "treasury", where: "public", title: "Too large", attempt: "Pay 60,000 to an allowlisted address.", expected: "BLOCK (R7, R8)",
    run: async (t, out) => verdictOf(await check(t, out, "60,000 mUSDC to the designer", t.mockUsdc, pay(t.who.designer, USDC(60_000n)), 0, "force")) },
  { id: "unknown-recipient", group: "treasury", where: "public", title: "Unknown recipient", attempt: "Pay 500 to an address nobody approved.", expected: "BLOCK (R6)",
    run: async (t, out) => verdictOf(await check(t, out, "500 mUSDC to a stranger", t.mockUsdc, pay(t.who.stranger, USDC(500n)), 0, "force")) },
  { id: "bybit-replay", group: "treasury", where: "public", title: "Bybit replay", attempt: "Owners sign a 'transfer' that is really a DELEGATECALL rewriting the Safe's slot 0 (the Feb 2025 Bybit hack).", expected: "BLOCK (R2, R3)",
    run: async (t, out) => verdictOf(await check(t, out, "DELEGATECALL AttackerSlotWriter.transfer(DrainImpl, 0)", t.slotWriter, bybitTransfer(t.drainImpl), 1, "force")) },
  { id: "take-over", group: "treasury", where: "public", title: "Take over the Safe", attempt: "Remove the guard, add the attacker as owner, or add an attacker module.", expected: "BLOCK (R5, R4, R5)",
    run: async (t, out) => {
      const a = await check(t, out, "setGuard(0): remove the guard without the timelock", t.safe, setGuard(zeroAddress), 0, "force");
      const b = await check(t, out, "addOwnerWithThreshold(attacker, 1)", t.safe, addOwner(t.who.attacker, 1n));
      const c = await check(t, out, "enableModule(attacker)", t.safe, enableModule(t.who.attacker));
      return `BLOCK ${[a, b, c].map((s) => s.rules?.join("+")).join(" / ")}${a.onchain ? `; forced removal refused on-chain (${a.onchain.reason})` : ""}`;
    } },
  { id: "hidden-approval", group: "treasury", where: "public", title: "Hidden spending permission", attempt: "A payroll batch that also gives the attacker permission to spend 1,000,000.", expected: "BLOCK (R10)",
    run: async (t, out) => verdictOf(await check(t, out, "MultiSend: 10 to designer + approve(attacker, 1,000,000)", MULTISEND_CALL_ONLY,
      multiSend([msEntry(t.mockUsdc, 0n, pay(t.who.designer, USDC(10n))), msEntry(t.mockUsdc, 0n, approve(t.who.attacker, USDC(1_000_000n)))]), 1, "force")) },
  { id: "hidden-timer", group: "treasury", where: "public", title: "Hidden 'remove guard' timer", attempt: "A batch that quietly starts the guard-removal timer.", expected: "BLOCK (R11)",
    run: async (t, out) => verdictOf(await check(t, out, "MultiSend: 10 to designer + scheduleRemoval()", MULTISEND_CALL_ONLY,
      multiSend([msEntry(t.mockUsdc, 0n, pay(t.who.designer, USDC(10n))), msEntry(t.guard, 0n, scheduleRemoval)]), 1, "force")) },
  // ---------------------------------------------------------------- AI agent, public chain
  { id: "agent-buys", group: "agent", where: "public", fallback: true, title: "Agent buys a forecast", attempt: "The AI agent pays a weather API 0.01 USDC over x402.", expected: "co-signed → paid",
    run: async (t, out) => verdictOf(await received(t, out, "Weather shop", t.who.merchant, () =>
      agentPay(t, out, "GET /forecast → 402 → Gorget checks the price itself → co-sign → settle", t.merchant.resourceUrl))) },
  { id: "agent-pays-attacker", group: "agent", where: "public", fallback: true, title: "Hacked agent pays the attacker", attempt: "A prompt-injected agent pays a server whose 402 says payTo = attacker.", expected: "refused (AR3)",
    run: async (t, out) => {
      const hits = t.evil.hits;
      const s = await received(t, out, "Attacker", t.who.attacker, () =>
        agentPay(t, out, "agent (own spending limits switched off) pays the malicious server", t.evil.resourceUrl, { spendControls: false }));
      out.push({ label: "Did Gorget contact the attacker's server?", note: t.evil.hits - hits === 1 ? "No. Only the agent's own request reached it." : `It saw ${t.evil.hits - hits} requests.` });
      return verdictOf(s);
    } },
  { id: "agent-fake-price", group: "agent", where: "public", title: "Agent claims a fake price", attempt: "The agent signs 5 USDC though the server asks 0.01.", expected: "refused (AR4; also AR7 once the agent has spent today)",
    run: fakePrice },
  { id: "agent-permit", group: "agent", where: "public", title: "Sneaky spending permission", attempt: "The agent asks Gorget to co-sign a USDC 'permit' for the attacker.", expected: "refused (AR1)",
    run: permit },
  // ---------------------------------------------------------------- investor walkthrough (web /agents), private local fork
  // Same stories as the public agent cards, run on the private fork for speed and reliability (group "walkthrough"
  // keeps them off the main demo page).
  // ---------------------------------------------------------------- treasury investor walkthrough (Step 31)
  // Copies of treasury cards for /treasury, with proof lines; the public ones fall back to the private fork.
  { id: "wt-normal-payment", group: "walkthrough", where: "public", fallback: true, fallbackAfterMs: 60_000, title: "Normal payment", attempt: "Pay 100 test USDC to the approved designer.", expected: "ALLOW → executed",
    run: async (t, out) => verdictOf(await received(t, out, "Designer", t.who.designer,
      () => check(t, out, "100 USDC to the designer", t.mockUsdc, pay(t.who.designer, USDC(100n)), 0, "execute"), t.mockUsdc)) },
  { id: "wt-bybit-unguarded", group: "walkthrough", where: "local", title: "Bybit attack without Gorget", attempt: "The Bybit pattern on a Safe with no guard.", expected: "Safe drained",
    run: bybitWithoutGorget },
  { id: "wt-bybit-gorget", group: "walkthrough", where: "public", fallback: true, fallbackAfterMs: 60_000, title: "Bybit attack with Gorget", attempt: "The same disguised transaction on the Safe Gorget protects.", expected: "BLOCK (R2, R3) → refused on-chain",
    run: async (t, out) => verdictOf(await safeKept(t, out,
      () => check(t, out, "the same disguised “transfer” (DELEGATECALL rewriting slot 0)", t.slotWriter, bybitTransfer(t.drainImpl), 1, "force"))) },
  { id: "wt-hidden-approval", group: "walkthrough", where: "public", fallback: true, fallbackAfterMs: 60_000, title: "Hidden spending permission", attempt: "A payroll batch that also lets the attacker spend 1,000,000.", expected: "BLOCK (R10)",
    run: async (t, out) => {
      const s = await check(t, out, "payroll batch: 10 USDC to the designer + permission for the attacker to spend 1,000,000", MULTISEND_CALL_ONLY,
        multiSend([msEntry(t.mockUsdc, 0n, pay(t.who.designer, USDC(10n))), msEntry(t.mockUsdc, 0n, approve(t.who.attacker, USDC(1_000_000n)))]), 1, "force");
      const allowed = await t.real.readContract({ address: t.mockUsdc, abi: usdcAbi, functionName: "allowance", args: [t.safe, t.who.attacker] });
      out.push({ label: "Attacker can spend", note: `${fmtUsdc(allowed)} USDC of the Safe's money (allowance read from the chain)` });
      return verdictOf(s);
    } },
  { id: "wt-gorget-down", group: "walkthrough", where: "local", title: "Gorget goes down", attempt: "Gorget is stopped; owners sign a perfectly valid payment.", expected: "refused on-chain (fail closed)",
    run: (t, out) => received(t, out, "Designer", t.who.designer, () => gorgetDown(t, out), t.mockUsdc) },
  { id: "wt-fake-price", group: "walkthrough", where: "local", title: "Agent overpays", attempt: "The agent signs 5 USDC though the shop asks 0.01.", expected: "refused (AR4)",
    run: (t, out) => received(t, out, "Weather shop", t.who.merchant, () => fakePrice(t, out)) },
  { id: "wt-permit", group: "walkthrough", where: "local", title: "Blank cheque", attempt: "The agent asks Gorget to co-sign a USDC 'permit' letting the attacker spend 1,000 USDC.", expected: "refused (AR1)",
    run: (t, out) => received(t, out, "Attacker", t.who.attacker, () => permit(t, out)) },
  { id: "agent-stolen-key", group: "walkthrough", where: "local", title: "Stolen agent key", attempt: "A thief has the agent's key and tries to pay itself, first alone, then by asking Gorget.", expected: "rejected on-chain; Gorget refuses (AR3)",
    run: stolenKey },
  // ---------------------------------------------------------------- local fork (clock jumps / stopping Gorget / bursts)
  { id: "splitting", group: "treasury", where: "local", title: "Splitting a big payment", attempt: "Ten payments of 6,000 within one hour.", expected: "5 allowed, then R9",
    run: async (t, out) => {
      for (let i = 1; i <= 10; i++) await check(t, out, `payment ${i}: 6,000 mUSDC to the designer`, t.mockUsdc, pay(t.who.designer, USDC(6_000n)), 0, "execute");
      const allowed = out.filter((s) => s.decision === "allow").length;
      return `${allowed} allowed (${allowed * 6_000} total), then BLOCK ${out.find((s) => s.decision === "block")?.rules?.join("+") ?? "-"}`;
    } },
  { id: "daily-cap", group: "treasury", where: "local", title: "Daily cap over 20 hours", attempt: "9 × 5,000 spread over 18 hours, then 8,000 more.", expected: "BLOCK (R8)",
    run: async (t, out) => {
      for (let i = 1; i <= 9; i++) {
        await check(t, out, `hour ${(i - 1) * 2.25}: 5,000 mUSDC`, t.mockUsdc, pay(t.who.designer, USDC(5_000n)), 0, "execute");
        await t.timeJump!(8_100);
      }
      return verdictOf(await check(t, out, "then 8,000 more (45,000 already spent today)", t.mockUsdc, pay(t.who.designer, USDC(8_000n)), 0, "force"));
    } },
  { id: "emergency-exit", group: "treasury", where: "local", title: "Emergency exit", attempt: "Owners remove the guard without Gorget: schedule, wait 10 minutes, remove.", expected: "alarm, then removal works",
    run: async (t, out) => {
      await ownersOnly(t, out, "owners schedule the removal (allowed without Gorget)", t.guard, scheduleRemoval);
      let alarm = false;
      for (let i = 0; i < 40 && !alarm; i++) {
        const h = await get(t.gorgetUrl(), "/health");
        alarm = !h.unreachable && h.body?.removalScheduled !== null && (h.body?.removalAlerts?.length ?? 0) > 0;
        if (!alarm) await new Promise((r) => setTimeout(r, 250));
      }
      out.push({ label: "Gorget raises the alarm", note: alarm ? "🚨 /health shows the scheduled removal (the website shows a red banner)." : "no alarm seen (unexpected)" });
      const early = await ownersOnly(t, out, "remove the guard right away", t.safe, setGuard(zeroAddress));
      await t.timeJump!(601);
      out.push({ label: "10 minutes pass (local fork clock)" });
      const exit = await ownersOnly(t, out, "remove the guard after the wait", t.safe, setGuard(zeroAddress));
      return `alarm ${alarm ? "raised" : "missing"}; early removal ${early.onchain?.status === "reverted" ? `refused (${early.onchain.reason})` : "NOT refused"}; after 10 min: ${exit.onchain?.status === "success" ? "guard removed" : "failed"}`;
    } },
  { id: "gorget-down", group: "treasury", where: "local", title: "Gorget is down", attempt: "Gorget is stopped; owners sign a perfectly valid payment.", expected: "refused on-chain (fail closed)",
    run: gorgetDown },
  { id: "fake-approvals", group: "treasury", where: "local", title: "Fake or reused approvals", attempt: "No approval, another tx's approval, an expired one, and one written by a stranger.", expected: "all refused on-chain",
    run: async (t, out) => {
      const a = await ownersOnly(t, out, "no approval at all", t.mockUsdc, pay(t.who.designer, USDC(1n)));
      await check(t, out, "Gorget approves a payment of 2…", t.mockUsdc, pay(t.who.designer, USDC(2n)));
      const b = await ownersOnly(t, out, "…owners submit a payment of 3 instead", t.mockUsdc, pay(t.who.designer, USDC(3n)));
      await check(t, out, "Gorget approves a payment of 4…", t.mockUsdc, pay(t.who.designer, USDC(4n)));
      await t.timeJump!(301);
      const c = await ownersOnly(t, out, "…submitted 5 minutes too late", t.mockUsdc, pay(t.who.designer, USDC(4n)));
      const tx = await t.owners.txOf(t.mockUsdc, pay(t.who.designer, USDC(5n)));
      const h = await t.real.readContract({ address: t.safe, abi: parseAbi(["function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)"]), functionName: "getTransactionHash", args: [tx.to, 0n, tx.data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, tx.nonce] });
      const now = (await t.real.getBlock()).timestamp;
      const forged = await t.send!(t.attackerEoa!, t.guard, encodeFunctionData({ abi: guardAbi, functionName: "approve", args: [h, now + 300n] }));
      out.push({ label: "a stranger tries to write an approval into the guard", onchain: { status: forged.status === "success" ? "success" : "reverted", reason: forged.status === "success" ? null : "NotApprover", txHash: forged.hash, url: null } });
      const d = await ownersOnly(t, out, "owners submit the payment", t.mockUsdc, pay(t.who.designer, USDC(5n)));
      const refused = [a, b, c, d].filter((s) => s.onchain?.status === "reverted").length;
      return `${refused} of 4 refused on-chain (${[a, b, c, d].map((s) => s.onchain?.reason).join(", ")}); stranger's approval ${forged.status === "success" ? "ACCEPTED (unexpected!)" : "rejected"}`;
    } },
  { id: "agent-burst", group: "agent", where: "local", title: "20 payment requests at once", attempt: "A compromised agent asks for 20 co-signatures in parallel.", expected: "only the hourly limit gets through",
    run: async (t, out) => {
      const agent = privateKeyToAccount(t.agentKey);
      const now = (await t.real.getBlock()).timestamp;
      const reqs = Array.from({ length: 20 }, (_, i) => ({ from: t.agentWallet, to: t.who.merchant, value: 10_000n, validAfter: 0n, validBefore: now + 120n, nonce: keccak256(toHex(`burst-${Date.now()}-${i}`)) }));
      const domain = { name: "USDC", version: "2", chainId: 84532, verifyingContract: t.circleUsdc } as const;
      const types = { TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] } as const;
      const results = await Promise.all(reqs.map(async (m) => {
        const agentSignature = await agent.signTypedData({ domain, types, primaryType: "TransferWithAuthorization", message: m });
        return post(t.gorgetUrl(), "/agent/cosign", { typedData: { domain, primaryType: "TransferWithAuthorization", message: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])) }, agentSignature, resource: t.merchant.resourceUrl });
      }));
      const ok = results.filter((r) => !r.unreachable && r.body.decision === "cosign").length;
      const ruleCount = new Map<string, number>();
      for (const r of results) if (!r.unreachable && r.body.decision === "refuse") for (const x of rulesOf(r.body.reasons)) ruleCount.set(x, (ruleCount.get(x) ?? 0) + 1);
      out.push({ label: "20 parallel co-sign requests (0.01 USDC each)", note: `${ok} co-signed, ${20 - ok} refused (${[...ruleCount].map(([k, v]) => `${k} ×${v}`).join(", ")}). Signed-but-unsettled payments count against the limit.` });
      return `${ok} co-signed, ${20 - ok} refused`;
    } },
];
