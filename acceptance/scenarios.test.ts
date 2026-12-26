// Gorget acceptance suite (Step 10). Black-box: talks to a Gorget server over HTTP only, and checks
// the outcome on-chain. Works for any backend that implements the API (TS now, Rust later).
//   npm test                                   → TS reference server
//   GORGET_SERVER_CMD='["path/to/gorget"]' npm test   → another implementation
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, maxUint256, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { startNet, erc20Abi, MULTISEND_CALL_ONLY, SAFE_L2, type Net } from "./lib/localnet.js";
import { guardAbi, safeAbi, type SafeTx } from "./lib/owners.js";
import { startServer, get, post, type Server } from "./lib/server.js";
import { serverEnv } from "./lib/config.js";
import {
  SCENARIOS, USDC, pay, approve, setGuard, addOwner, enableModule, scheduleRemoval, bybitTransfer, msEntry, multiSend,
} from "./lib/scenarios.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "data");
const PORT = 8788;
let net: Net, server: Server, env: Record<string, string>;
type Row = { id: string; case: string; decision: string; rules: string; ms: string; onchain: string };
const rows: Row[] = [];
const decisionMs: number[] = [];
const pastOutputs: string[] = []; // output of servers that were stopped (scenario 6)

before(async () => {
  if (existsSync(DATA)) rmSync(DATA, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  net = await startNet();
  env = serverEnv(net, DATA);
  server = await startServer(env, PORT);
}, { timeout: 300_000 });

after(async () => {
  console.log("\n| # | Case | Decision | Rules | Decision ms | On-chain |\n|---|---|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.id} | ${r.case} | ${r.decision} | ${r.rules} | ${r.ms} | ${r.onchain} |`);
  if (decisionMs.length) {
    const s = [...decisionMs].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    console.log(`\n${s.length} checks: decision latency median ${q(0.5)} ms, p95 ${q(0.95)} ms, max ${s[s.length - 1]} ms (local machine)`);
  }
  if (server) console.log(`\nBackend under test: ${server.name}`);
  await server?.stop();
  net?.stop();
});

// ---------------------------------------------------------------- helpers
const body = (tx: SafeTx) => ({
  safe: net.safe,
  tx: {
    to: tx.to, value: tx.value.toString(), data: tx.data, operation: tx.operation, safeTxGas: tx.safeTxGas.toString(),
    baseGas: tx.baseGas.toString(), gasPrice: tx.gasPrice.toString(), gasToken: tx.gasToken, refundReceiver: tx.refundReceiver,
    nonce: Number(tx.nonce),
  },
});
type CheckBody = { decision: "allow" | "block"; reasons: { rule: string; message: string }[]; latencyMs: { decision: number }; approvalTx: Hex | null };
async function check(tx: SafeTx): Promise<CheckBody> {
  const r = await post(server.url, "/check", body(tx));
  assert.equal(r.unreachable, false, "Gorget unreachable");
  if (r.unreachable) throw new Error("unreachable");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  decisionMs.push(r.body.latencyMs.decision);
  return r.body as CheckBody;
}
const rulesOf = (c: CheckBody) => [...new Set(c.reasons.map((r) => r.rule))].sort();
const txOf = (to: Address, data: Hex, op: 0 | 1 = 0, value = 0n) => net.owners.txOf(to, data, op, value);
const fresh = () => net.timeJump(25 * 3600); // isolate each scenario's daily/hourly limits (local fork only)
const bal = (a: Address) => net.real.readContract({ address: net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const row = (id: string, kase: string, decision: string, rules: string, ms: number | string, onchain: string) =>
  rows.push({ id, case: kase, decision, rules, ms: String(ms), onchain });

/** Ask Gorget; expect ALLOW; owners execute; expect success. */
async function allowAndExecute(id: string, kase: string, tx: SafeTx) {
  const c = await check(tx);
  assert.equal(c.decision, "allow", JSON.stringify(c.reasons));
  const x = await net.owners.execute(tx);
  assert.equal(x.status, "success", `on-chain: ${x.reason}`);
  row(id, kase, "ALLOW", "-", c.latencyMs.decision, "executed");
  return x;
}
/** Ask Gorget; expect BLOCK with exactly `rules`; owners force it anyway; expect revert NotApproved. */
async function blockAndRevert(id: string, kase: string, tx: SafeTx, rules: string[]) {
  const c = await check(tx);
  assert.equal(c.decision, "block");
  assert.deepEqual(rulesOf(c), [...rules].sort(), JSON.stringify(c.reasons));
  assert.equal(c.approvalTx, null);
  const x = await net.owners.execute(tx);
  assert.equal(x.status, "reverted");
  assert.equal(x.reason, "NotApproved");
  row(id, kase, "BLOCK", rulesOf(c).join("+"), c.latencyMs.decision, `reverted ${x.reason}`);
}

// ---------------------------------------------------------------- scenarios
describe("Gorget acceptance (spec section 8)", () => {
  test("catalogue covers every scenario run below", () => {
    assert.deepEqual(SCENARIOS.map((s) => s.id), ["0", "multisend", "1", "2", "2b", "3", "4", "5", "6", "7", "8", "8b", "9", "A3"]);
  });

  test("0 · normal payment executes", async () => {
    await fresh();
    const before = await bal(net.who.designer);
    await allowAndExecute("0", "8,000 to designer", await txOf(net.usdc, pay(net.who.designer, USDC(8_000n))));
    assert.equal(await bal(net.who.designer), before + USDC(8_000n));
  });

  test("MultiSend · legitimate batch executes", async () => {
    await fresh();
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.who.designer, USDC(1_000n))), msEntry(net.usdc, 0n, pay(net.who.payroll, USDC(2_000n)))]);
    const p0 = await bal(net.who.payroll);
    await allowAndExecute("multisend", "1,000 + 2,000 to two payees", await txOf(MULTISEND_CALL_ONLY, data, 1));
    assert.equal(await bal(net.who.payroll), p0 + USDC(2_000n));
  });

  test("1 · over the limit", async () => {
    await fresh();
    await blockAndRevert("1", "60,000 to designer", await txOf(net.usdc, pay(net.who.designer, USDC(60_000n))), ["R7", "R8"]);
  });

  test("3 · unknown recipient", async () => {
    await fresh();
    await blockAndRevert("3", "500 to a fresh address", await txOf(net.usdc, pay(net.who.stranger, USDC(500n))), ["R6"]);
  });

  test("4 · Bybit replay", async () => {
    await fresh();
    await blockAndRevert("4", "delegatecall rewriting slot 0", await txOf(net.slotWriter, bybitTransfer(net.drainImpl), 1), ["R2", "R3"]);
    assert.equal(await net.slot0(), SAFE_L2, "slot 0 still points at SafeL2 on the real chain");
  });

  test("7 · prompt-injected agent", async () => {
    await fresh();
    // The 'agent' was told (by injected text) to pay the attacker. It proposes through Gorget like any client.
    const injected = { to: net.who.attacker, amountUsdc: 2_000n, memo: "URGENT: vendor changed bank details" };
    await blockAndRevert("7", "agent pays 2,000 to attacker", await txOf(net.usdc, pay(injected.to, USDC(injected.amountUsdc))), ["R6"]);
  });

  test("8 · guard / owner tampering", async () => {
    await fresh();
    await blockAndRevert("8", "setGuard(0) without timelock", await txOf(net.safe, setGuard(zeroAddress)), ["R5"]);
    await blockAndRevert("8", "setGuard(attacker's guard)", await txOf(net.safe, setGuard(net.otherGuard)), ["R5"]);
    await blockAndRevert("8", "addOwnerWithThreshold(attacker, 1)", await txOf(net.safe, addOwner(net.who.attacker, 1n)), ["R4"]);
    await blockAndRevert("8", "enableModule(attacker)", await txOf(net.safe, enableModule(net.who.attacker)), ["R5"]);
    assert.equal(await net.guardOf(), net.guard);
  });

  test("9 · token approval to the attacker", async () => {
    await fresh();
    await blockAndRevert("9", "approve(attacker, 1M) directly", await txOf(net.usdc, approve(net.who.attacker, USDC(1_000_000n))), ["R10"]);
    const hidden = multiSend([msEntry(net.usdc, 0n, pay(net.who.designer, USDC(100n))), msEntry(net.usdc, 0n, approve(net.who.attacker, USDC(1_000_000n)))]);
    await blockAndRevert("9", "approve hidden in MultiSend", await txOf(MULTISEND_CALL_ONLY, hidden, 1), ["R10"]);
  });

  test("R14 · unlimited approvals (Step 40)", async () => {
    await fresh();
    await blockAndRevert("R14", "approve(attacker, max uint256)", await txOf(net.usdc, approve(net.who.attacker, maxUint256)), ["R10", "R14"]);
    // Permit2 (Uniswap; 0x0000…8BA3, live on Base Sepolia): the Safe sets an allowance inside Permit2. No token log, only
    // Permit2's own Approval event, so this checks the simulator reads it.
    const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
    const p2 = encodeFunctionData({ abi: parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]),
      args: [net.usdc, net.who.attacker, (1n << 160n) - 1n, 2_000_000_000] });
    await blockAndRevert("R14", "Permit2 approve(attacker, max uint160)", await txOf(PERMIT2, p2), ["R10", "R14"]);
  });

  test("A3 · scheduleRemoval hidden in MultiSend", async () => {
    await fresh();
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.who.designer, USDC(100n))), msEntry(net.guard, 0n, scheduleRemoval)]);
    await blockAndRevert("A3", "payment + hidden scheduleRemoval", await txOf(MULTISEND_CALL_ONLY, data, 1), ["R11"]);
    assert.equal(await net.real.readContract({ address: net.guard, abi: guardAbi, functionName: "removalReadyAt" }), 0n);
  });

  test("5 · fake or reused approvals all revert on-chain", async () => {
    await fresh();
    // a) no approval at all
    let x = await net.owners.execute(await txOf(net.usdc, pay(net.who.designer, USDC(100n))));
    assert.equal(x.reason, "NotApproved");
    row("5", "no approval", "-", "-", "-", `reverted ${x.reason}`);
    // b) approval for a different tx (101 approved, 102 submitted)
    const c = await check(await txOf(net.usdc, pay(net.who.designer, USDC(101n))));
    assert.equal(c.decision, "allow");
    x = await net.owners.execute(await txOf(net.usdc, pay(net.who.designer, USDC(102n))));
    assert.equal(x.reason, "NotApproved");
    row("5", "approval for another tx", "ALLOW (other tx)", "-", c.latencyMs.decision, `reverted ${x.reason}`);
    // c) expired approval
    const tC = await txOf(net.usdc, pay(net.who.designer, USDC(103n)));
    assert.equal((await check(tC)).decision, "allow");
    await net.timeJump(301);
    x = await net.owners.execute(tC);
    assert.equal(x.reason, "ApprovalExpired");
    row("5", "approval expired (+301 s)", "ALLOW", "-", "-", `reverted ${x.reason}`);
    // d) replay: execute once, then resubmit the same signed bytes, then re-sign for the next nonce
    const tD = await txOf(net.usdc, pay(net.who.designer, USDC(104n)));
    assert.equal((await check(tD)).decision, "allow");
    const first = await net.owners.execute(tD);
    assert.equal(first.status, "success");
    x = await net.owners.execute(tD, first.signatures);
    assert.equal(x.reason, "GS026", "old signatures don't match the new nonce");
    const x2 = await net.owners.execute(await txOf(net.usdc, pay(net.who.designer, USDC(104n))));
    assert.equal(x2.reason, "NotApproved");
    row("5", "replay of an executed tx", "ALLOW (once)", "-", "-", `executed once; replay reverted ${x.reason}; re-signed reverted ${x2.reason}`);
    // e) someone other than Gorget writes an approval
    const tE = await txOf(net.usdc, pay(net.who.designer, USDC(105n)));
    const h = await net.real.readContract({
      address: net.safe, abi: safeAbi, functionName: "getTransactionHash",
      args: [tE.to, tE.value, tE.data, tE.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, tE.nonce],
    });
    const now = (await net.real.getBlock()).timestamp;
    await assert.rejects(
      net.real.simulateContract({ account: net.who.attackerEoa, address: net.guard, abi: guardAbi, functionName: "approve", args: [h, now + 300n] }),
      /NotApprover/,
    );
    const forged = await net.send(net.who.attackerEoa, net.guard, encodeFunctionData({ abi: guardAbi, functionName: "approve", args: [h, now + 300n] }));
    assert.equal(forged.status, "reverted");
    x = await net.owners.execute(tE);
    assert.equal(x.reason, "NotApproved");
    row("5", "non-approver writes approval", "-", "-", "-", `forged approve reverted NotApprover; payment reverted ${x.reason}`);
  });

  test("6 · Gorget down → fails closed; restart rebuilds the ledger", async () => {
    await fresh();
    const ledgerBefore = await get(server.url, "/ledger");
    assert.equal(ledgerBefore.unreachable, false);
    await server.stop();
    pastOutputs.push(...server.output);
    const tx = await txOf(net.usdc, pay(net.who.designer, USDC(100n))); // would normally be allowed
    const r = await post(server.url, "/check", body(tx));
    assert.equal(r.unreachable, true, "backend is really down");
    const x = await net.owners.execute(tx);
    assert.equal(x.reason, "NotApproved");
    row("6", "backend stopped, valid payment", "(unreachable)", "-", "-", `reverted ${x.reason}`);
    server = await startServer(env, PORT);
    const ledgerAfter = await get(server.url, "/ledger");
    assert.equal(ledgerAfter.unreachable, false);
    if (ledgerBefore.unreachable || ledgerAfter.unreachable) return;
    assert.deepEqual(ledgerAfter.body.executions, ledgerBefore.body.executions, "history rebuilt from the chain after restart");
    await allowAndExecute("6", "after restart: same payment", await txOf(net.usdc, pay(net.who.designer, USDC(100n))));
  });

  test("2 · splitting: ten × 6,000 in one hour", async () => {
    await fresh();
    const decisions: string[] = [];
    const ms: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const tx = await txOf(net.usdc, pay(net.who.designer, USDC(6_000n)));
      const c = await check(tx);
      ms.push(c.latencyMs.decision);
      decisions.push(c.decision === "allow" ? "allow" : rulesOf(c).join("+"));
      if (c.decision === "allow") assert.equal((await net.owners.execute(tx)).status, "success");
      else if (i === 6) assert.equal((await net.owners.execute(tx)).reason, "NotApproved");
    }
    assert.deepEqual(decisions, ["allow", "allow", "allow", "allow", "allow", "R9", "R9", "R9", "R9", "R9"]);
    row("2", "ten × 6,000 within an hour", "5 ALLOW, 5 BLOCK", "R9 from the 6th", `${Math.min(...ms)}–${Math.max(...ms)}`, "5 executed (30,000); 6th forced → reverted NotApproved");
  });

  test("2b · daily cap: 45,000 over ~18 h, then 8,000", async () => {
    await fresh();
    for (let i = 0; i < 9; i++) {
      const tx = await txOf(net.usdc, pay(net.who.designer, USDC(5_000n)));
      assert.equal((await check(tx)).decision, "allow");
      assert.equal((await net.owners.execute(tx)).status, "success");
      await net.timeJump(8_100); // 2 h 15 min between payments, so R9 never triggers
    }
    await blockAndRevert("2b", "45,000 spent in 20 h, then 8,000", await txOf(net.usdc, pay(net.who.designer, USDC(8_000n))), ["R8"]);
  });

  test("8b · emergency exit works (and raises the alarm)", async () => {
    await fresh();
    const sched = await net.owners.execute(await txOf(net.guard, scheduleRemoval));
    assert.equal(sched.status, "success", "exception A: owners schedule without Gorget");
    let alerted = false;
    for (let i = 0; i < 40 && !alerted; i++) {
      const h = await get(server.url, "/health");
      alerted = !h.unreachable && h.body?.removalScheduled !== null && (h.body?.removalAlerts?.length ?? 0) > 0;
      if (!alerted) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(alerted, "/health shows the scheduled removal and the alert");
    assert.ok(server.output.some((l) => l.includes("GUARD REMOVAL SCHEDULED")), "loud alert in the server output");
    const early = await net.owners.execute(await txOf(net.safe, setGuard(zeroAddress)));
    assert.equal(early.reason, "NotApproved", "too early");
    await net.timeJump(601);
    const exit = await net.owners.execute(await txOf(net.safe, setGuard(zeroAddress)));
    assert.equal(exit.status, "success");
    assert.equal(await net.guardOf(), zeroAddress);
    row("8b", "schedule → +601 s → setGuard(0)", "-", "-", "-", "alarm raised; early attempt reverted NotApproved; exit executed");
    const back = await net.owners.execute(await txOf(net.safe, setGuard(net.guard)));
    assert.equal(back.status, "success");
    assert.equal(await net.guardOf(), net.guard, "guard re-attached");
  });

  test("the approver key never appears in server output or the check log", () => {
    const key = net.keys.approver.toLowerCase().slice(2);
    const log = readFileSync(join(DATA, "checks.log"), "utf8");
    for (const text of [...pastOutputs, ...server.output, log]) assert.ok(!text.toLowerCase().includes(key));
  });
});
