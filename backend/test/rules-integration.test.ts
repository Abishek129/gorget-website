// Step 8: real transactions through the real simulator, then the rules. Two local chains (localnet.ts).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, encodePacked, parseAbi, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { startLocalnet, safeAbi, erc20Abi, type Localnet } from "./helpers/localnet.js";
import { Simulator } from "../src/simulate.js";
import { parsePolicy, MICRO, type Policy } from "../src/policy.js";
import { evaluate, type Decision, type LedgerSummary } from "../src/rules.js";
import { readSafeConfig, MULTISEND_CALL_ONLY, type SafeTx } from "../src/safe.js";

let net: Localnet;
let sim: Simulator;
let policy: Policy;
const USDC = (n: bigint) => n * 10n ** 6n;
const emptyLedger: LedgerSummary = { spent24hMicroUsd: 0n, txCountLastHour: 0 };
const log: string[] = [];

before(async () => {
  net = await startLocalnet();
  sim = new Simulator({ chains: net.chains, guard: net.guard });
  policy = parsePolicy({
    maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: 5, ethPriceUsd: 3000,
    tokens: [{ symbol: "mUSDC", address: net.usdc, decimals: 6, priceUsd: 1 }],
    allowedRecipients: [net.accounts.designer, net.accounts.payroll],
    allowedDelegatecallTargets: [MULTISEND_CALL_ONLY], allowedSpenders: [], approvalTtlSeconds: 300,
  });
}, { timeout: 300_000 });
after(() => {
  console.log("\nScenario results:\n" + log.map((l) => "  " + l).join("\n"));
  net?.stop();
});

async function judge(name: string, tx: SafeTx, ledger: LedgerSummary | null = emptyLedger): Promise<Decision> {
  const r = await sim.simulate(net.safe, tx);
  const realNonce = (await readSafeConfig(net.chains.real, net.safe)).nonce;
  const d = evaluate({ safe: net.safe, guard: net.guard, tx, realNonce, sim: r, policy, ledger });
  if (process.env.DEBUG_RULES === name) console.log(JSON.stringify(d.reasons, null, 1));
  log.push(`${name.padEnd(34)} ${d.decision.toUpperCase().padEnd(5)} ${[...new Set(d.reasons.map((x) => x.rule))].join(",") || "-"}  (sim ${r.timingsMs.total} ms)`);
  return d;
}
const tx = (to: Address, data: Hex, op: 0 | 1 = 0, value = 0n) => net.txOf(to, data, op, value);
const ruleSet = (d: Decision) => [...new Set(d.reasons.map((r) => r.rule))].sort();
const pay = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
const safeCall = (fn: "setGuard" | "changeThreshold" | "addOwnerWithThreshold" | "enableModule", args: readonly unknown[]) =>
  encodeFunctionData({ abi: safeAbi, functionName: fn, args: args as never });
const msEntry = (to: Address, value: bigint, data: Hex) =>
  encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, to, value, BigInt((data.length - 2) / 2), data]);
const multiSend = (entries: Hex[]) =>
  encodeFunctionData({ abi: parseAbi(["function multiSend(bytes transactions)"]), functionName: "multiSend", args: [`0x${entries.map((e) => e.slice(2)).join("")}`] });
const scheduleRemoval = encodeFunctionData({ abi: parseAbi(["function scheduleRemoval()"]), functionName: "scheduleRemoval" });

describe("rules on real simulations", () => {
  test("0 · normal 8,000 mUSDC payment → ALLOW", async () => {
    const d = await judge("0 normal payment", await tx(net.usdc, pay(net.accounts.designer, USDC(8_000n))));
    assert.equal(d.decision, "allow", JSON.stringify(d.reasons));
    assert.equal(d.outflowMicroUsd, 8_000n * MICRO);
  });
  test("MultiSend paying two allowlisted people under the caps → ALLOW", async () => {
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.accounts.designer, USDC(1_000n))), msEntry(net.usdc, 0n, pay(net.accounts.payroll, USDC(2_000n)))]);
    const d = await judge("MultiSend 2 payees", await tx(MULTISEND_CALL_ONLY, data, 1));
    assert.equal(d.decision, "allow", JSON.stringify(d.reasons));
    assert.equal(d.outflowMicroUsd, 3_000n * MICRO);
  });
  test("1 ETH to the designer ($3,000 at the policy price) → ALLOW", async () => {
    const d = await judge("1 ETH payment", await tx(net.accounts.designer, "0x", 0, parseEther("1")));
    assert.equal(d.decision, "allow", JSON.stringify(d.reasons));
    assert.equal(d.outflowMicroUsd, 3_000n * MICRO);
  });
  test("1 · 60,000 mUSDC → R7 (and R8: over the daily cap too)", async () => {
    const d = await judge("1 over the limit", await tx(net.usdc, pay(net.accounts.designer, USDC(60_000n))));
    assert.deepEqual(ruleSet(d), ["R7", "R8"]);
  });
  test("3 · 500 mUSDC to an unknown address → R6", async () => {
    const d = await judge("3 unknown recipient", await tx(net.usdc, pay(net.accounts.attacker, USDC(500n))));
    assert.deepEqual(ruleSet(d), ["R6"]);
  });
  test("4 · Bybit replay → R2 + R3", async () => {
    const data = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256)"]), functionName: "transfer", args: [net.drainImpl, 0n] });
    const d = await judge("4 Bybit replay", await tx(net.slotWriter, data, 1));
    assert.deepEqual(ruleSet(d), ["R2", "R3"]);
    assert.equal(d.configChanges.singleton, true);
    assert.match(d.reasons.find((r) => r.rule === "R3")!.message, /slot 0/);
  });
  test("8 · setGuard(0) → R5", async () => {
    const d = await judge("8 setGuard(0)", await tx(net.safe, safeCall("setGuard", [zeroAddress])));
    assert.deepEqual(ruleSet(d), ["R5"]);
    assert.equal(d.configChanges.guard, true);
  });
  test("8 · changeThreshold(1) → R4", async () => {
    const d = await judge("8 changeThreshold(1)", await tx(net.safe, safeCall("changeThreshold", [1n])));
    assert.deepEqual(ruleSet(d), ["R4"]);
  });
  test("8 · addOwnerWithThreshold(attacker, 1) → R4", async () => {
    const d = await judge("8 add attacker as owner", await tx(net.safe, safeCall("addOwnerWithThreshold", [net.accounts.attacker, 1n])));
    assert.deepEqual(ruleSet(d), ["R4"]);
    assert.equal(d.configChanges.owners, true);
    assert.equal(d.configChanges.threshold, true);
  });
  test("8 · enableModule(attacker) → R5", async () => {
    const d = await judge("8 enable attacker module", await tx(net.safe, safeCall("enableModule", [net.accounts.attacker])));
    assert.deepEqual(ruleSet(d), ["R5"]);
    assert.equal(d.configChanges.modules, true);
  });
  test("9 · USDC.approve(attacker) directly → R10", async () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [net.accounts.attacker, USDC(1_000_000n)] });
    const d = await judge("9 approve(attacker)", await tx(net.usdc, data));
    assert.deepEqual(ruleSet(d), ["R10"]);
  });
  test("9 · USDC.approve(attacker) hidden in MultiSend → R10", async () => {
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [net.accounts.attacker, USDC(1_000_000n)] });
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.accounts.designer, USDC(100n))), msEntry(net.usdc, 0n, approve)]);
    const d = await judge("9 approve hidden in MultiSend", await tx(MULTISEND_CALL_ONLY, data, 1));
    assert.deepEqual(ruleSet(d), ["R10"]);
  });
  test("A3 · scheduleRemoval hidden in MultiSend → R11", async () => {
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.accounts.designer, USDC(100n))), msEntry(net.guard, 0n, scheduleRemoval)]);
    const d = await judge("A3 hidden scheduleRemoval", await tx(MULTISEND_CALL_ONLY, data, 1));
    assert.deepEqual(ruleSet(d), ["R11"]);
  });
  test("A3 · scheduleRemoval sent to /check directly → R11", async () => {
    const d = await judge("A3 direct scheduleRemoval", await tx(net.guard, scheduleRemoval));
    assert.deepEqual(ruleSet(d), ["R11"]);
  });
  test("A5 · gas refund to the attacker → R0 (and R6: the refund pays a stranger)", async () => {
    const base = await tx(net.usdc, pay(net.accounts.designer, USDC(100n)));
    const d = await judge("A5 gas refund", { ...base, gasPrice: 1n, refundReceiver: net.accounts.attacker });
    assert.ok(ruleSet(d).includes("R0"), JSON.stringify(d.reasons));
    assert.equal(d.decision, "block");
  });
  test("wrong nonce → R0 + R1", async () => {
    const base = await tx(net.usdc, pay(net.accounts.designer, USDC(100n)));
    const d = await judge("wrong nonce", { ...base, nonce: base.nonce + 1n });
    assert.deepEqual(ruleSet(d), ["R0", "R1"]);
  });
  test("R8 · daily cap: 45,000 already spent + 8,000 → R8", async () => {
    const d = await judge("R8 daily cap", await tx(net.usdc, pay(net.accounts.designer, USDC(8_000n))), { spent24hMicroUsd: 45_000n * MICRO, txCountLastHour: 1 });
    assert.deepEqual(ruleSet(d), ["R8"]);
  });
  test("R9 · 5 transactions already this hour → R9", async () => {
    const d = await judge("R9 rate limit", await tx(net.usdc, pay(net.accounts.designer, USDC(100n))), { spent24hMicroUsd: 500n * MICRO, txCountLastHour: 5 });
    assert.deepEqual(ruleSet(d), ["R9"]);
  });
  test("spending history unavailable → R8 + R9 (fail closed)", async () => {
    const d = await judge("ledger unavailable", await tx(net.usdc, pay(net.accounts.designer, USDC(100n))), null);
    assert.deepEqual(ruleSet(d), ["R8", "R9"]);
  });
});
