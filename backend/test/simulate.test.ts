// Step 7 (Phase 4a): simulator tests on two local chains (see helpers/localnet.ts).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, encodePacked, keccak256, pad, parseAbi, parseEther, toHex, zeroAddress, type Address, type Hex } from "viem";
import { startLocalnet, safeAbi, erc20Abi, type Localnet } from "./helpers/localnet.js";
import { Simulator, TOPIC, type SimOk, type SimResult } from "../src/simulate.js";
import { readSafeConfig, MULTISEND_CALL_ONLY } from "../src/safe.js";

let net: Localnet;
let sim: Simulator;
const USDC = (n: bigint) => n * 10n ** 6n;
const timings: { name: string; t: Record<string, number> }[] = [];

before(async () => {
  net = await startLocalnet();
  sim = new Simulator({ chains: net.chains, guard: net.guard });
}, { timeout: 300_000 });
after(() => {
  if (timings.length) {
    console.log("\nSimulation timings (ms):");
    for (const { name, t } of timings) console.log(`  ${name.padEnd(28)} ${Object.entries(t).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  }
  net?.stop();
});

/** State of the Safe on a chain, to prove simulations leave no trace. */
async function state(which: "real" | "sim") {
  const c = net.chains[which];
  const [cfg, usdc, eth] = await Promise.all([
    readSafeConfig(c, net.safe),
    c.readContract({ address: net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [net.safe] }),
    c.getBalance({ address: net.safe }),
  ]);
  return { ...cfg, usdc, eth };
}

/** Simulate, and check both chains are untouched afterwards. */
async function run(name: string, to: Address, data: Hex, op: 0 | 1 = 0, value = 0n): Promise<SimOk> {
  const realBefore = await state("real");
  const r = await sim.simulate(net.safe, await net.txOf(to, data, op, value));
  assert.equal(r.ok, true, `simulation failed: ${(r as { error?: string }).error}`);
  const ok = r as SimOk;
  timings.push({ name, t: ok.timingsMs });
  assert.deepEqual(await state("real"), realBefore, "real chain must be untouched");
  assert.deepEqual(await state("sim"), realBefore, "fork must be rolled back to the real state");
  return ok;
}
const safeChanges = (r: SimOk) => r.storageChanges.filter((c) => c.address === net.safe);
const guardChanges = (r: SimOk) => r.storageChanges.filter((c) => c.address === net.guard);
const pay = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
const msEntry = (to: Address, value: bigint, data: Hex) =>
  encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, to, value, BigInt((data.length - 2) / 2), data]);
const multiSend = (entries: Hex[]) =>
  encodeFunctionData({ abi: parseAbi(["function multiSend(bytes transactions)"]), functionName: "multiSend", args: [`0x${entries.map((e) => e.slice(2)).join("")}`] });

describe("simulator", () => {
  test("event topics equal keccak256 of their signatures (and the `cast keccak` values)", () => {
    assert.equal(TOPIC.Transfer, keccak256(toHex("Transfer(address,address,uint256)")));
    assert.equal(TOPIC.Approval, keccak256(toHex("Approval(address,address,uint256)")));
    assert.equal(TOPIC.ApprovalForAll, keccak256(toHex("ApprovalForAll(address,address,bool)")));
    assert.equal(TOPIC.ExecutionSuccess, keccak256(toHex("ExecutionSuccess(bytes32,uint256)")));
    assert.equal(TOPIC.ExecutionFailure, keccak256(toHex("ExecutionFailure(bytes32,uint256)")));
    assert.equal(TOPIC.Permit2Approval, keccak256(toHex("Approval(address,address,address,uint160,uint48)")));
    assert.equal(TOPIC.Permit2Permit, keccak256(toHex("Permit(address,address,address,uint160,uint48,uint48)")));
  });

  test("normal 8,000 mUSDC payment: one Transfer, only the Safe nonce changes", async () => {
    const r = await run("control payment", net.usdc, pay(net.accounts.designer, USDC(8_000n)));
    assert.equal(r.executed, true);
    assert.equal(r.revertReason, null);
    assert.deepEqual(r.tokenTransfers, [{ token: net.usdc, from: net.safe, to: net.accounts.designer, value: USDC(8_000n), standard: "erc20" }]);
    assert.deepEqual(safeChanges(r).map((c) => c.label), ["nonce"]);
    assert.deepEqual(guardChanges(r).map((c) => [c.label, BigInt(c.after)]), [["approvals[thisTx]", 0n]], "only this tx's approval is used up");
    assert.deepEqual(r.ethOut, []);
    assert.deepEqual(r.approvals, []);
    assert.deepEqual(r.unsupported, []);
  });

  test("Bybit replay (delegatecall that rewrites slot 0) → slot 0 change detected", async () => {
    const data = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256)"]), functionName: "transfer", args: [net.drainImpl, 0n] });
    const r = await run("bybit replay", net.slotWriter, data, 1);
    const s0 = safeChanges(r).find((c) => c.label === "singleton");
    assert.ok(s0, "slot 0 change must be reported");
    assert.equal(s0.after, pad(net.drainImpl.toLowerCase() as Hex, { size: 32 }));
    assert.equal(r.configAfter.singleton, net.drainImpl, "read from storage, not via getters");
    assert.deepEqual(r.tokenTransfers, [], "it moves no money itself, which is why balance-only checks miss it");
  });

  test("setGuard(0) → guard slot change detected (the A1 hole is closed)", async () => {
    const r = await run("setGuard(0)", net.safe, encodeFunctionData({ abi: safeAbi, functionName: "setGuard", args: [zeroAddress] }));
    const g = safeChanges(r).find((c) => c.label === "guard");
    assert.ok(g, "guard change must be reported");
    assert.equal(BigInt(g.after), 0n);
    assert.equal(r.configBefore.guard, net.guard);
    assert.equal(r.configAfter.guard, zeroAddress);
  });

  test("changeThreshold(1) → threshold change detected", async () => {
    const r = await run("changeThreshold(1)", net.safe, encodeFunctionData({ abi: safeAbi, functionName: "changeThreshold", args: [1n] }));
    const t = safeChanges(r).find((c) => c.label === "threshold");
    assert.ok(t);
    assert.equal(BigInt(t.before), 2n);
    assert.equal(BigInt(t.after), 1n);
  });

  test("USDC.approve(attacker, 1,000,000) → token approval detected", async () => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [net.accounts.attacker, USDC(1_000_000n)] });
    const r = await run("approve(attacker)", net.usdc, data);
    assert.deepEqual(r.approvals, [{ kind: "approval", token: net.usdc, owner: net.safe, spender: net.accounts.attacker, value: USDC(1_000_000n) }]);
    assert.deepEqual(r.tokenTransfers, [], "no tokens move yet, which is why R6–R8 alone would miss it");
  });

  test("1 ETH payment → recipient found in the call trace; matches balance drop", async () => {
    const r = await run("1 ETH payment", net.accounts.designer, "0x", 0, parseEther("1"));
    assert.deepEqual(r.ethOut.map((m) => [m.to, m.value]), [[net.accounts.designer, parseEther("1")]]);
    assert.equal(r.safeEthDelta, -parseEther("1"));
    assert.deepEqual(r.unsupported, []);
  });

  test("ETH inside a MultiSend batch → each recipient found (A4)", async () => {
    const data = multiSend([msEntry(net.accounts.designer, parseEther("0.5"), "0x"), msEntry(net.accounts.payroll, parseEther("0.25"), "0x")]);
    const r = await run("MultiSend 2× ETH", MULTISEND_CALL_ONLY, data, 1);
    assert.equal(r.executed, true);
    assert.deepEqual(r.ethOut.map((m) => [m.to, m.value]), [[net.accounts.designer, parseEther("0.5")], [net.accounts.payroll, parseEther("0.25")]]);
    assert.equal(r.safeEthDelta, -parseEther("0.75"));
    assert.deepEqual(safeChanges(r).map((c) => c.label), ["nonce"]);
  });

  test("a failing transaction is reported as failed, and the fork is still cleaned up", async () => {
    const r = await run("overspend (reverts)", net.usdc, pay(net.accounts.designer, USDC(2_000_000n)));
    assert.equal(r.executed, false);
    assert.equal(r.revertReason, "GS013", "Safe: inner call failed with safeTxGas = gasPrice = 0");
    assert.deepEqual(r.tokenTransfers, []);
  });

  test("wrong nonce → simulation refuses (ok: false)", async () => {
    const tx = await net.txOf(net.usdc, pay(net.accounts.designer, 1n));
    const r: SimResult = await sim.simulate(net.safe, { ...tx, nonce: tx.nonce + 1n });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /nonce/);
  });

  test("real chain moves on → fork is reset before the next simulation (A8)", async () => {
    await net.execReal(net.usdc, pay(net.accounts.designer, USDC(1n)));
    const r = await run("after real tx (fork reset)", net.usdc, pay(net.accounts.designer, USDC(5n)));
    assert.equal(r.forkWasReset, true);
    assert.equal(r.executed, true);
    const again = await run("next (no reset)", net.usdc, pay(net.accounts.designer, USDC(5n)));
    assert.equal(again.forkWasReset, false);
  });

  test("parallel requests are queued, not run at the same time", async () => {
    const amounts = [USDC(100n), USDC(200n), USDC(300n)];
    const before = await state("real");
    const txs = await Promise.all(amounts.map((a) => net.txOf(net.usdc, pay(net.accounts.designer, a))));
    const rs = await Promise.all(txs.map((tx) => sim.simulate(net.safe, tx)));
    rs.forEach((r, i) => {
      assert.equal(r.ok, true);
      const ok = r as SimOk;
      assert.equal(ok.executed, true);
      assert.equal(ok.tokenTransfers[0]?.value, amounts[i], "each result belongs to its own request");
    });
    assert.deepEqual(await state("sim"), before);
  });

  test("every step is timed", async () => {
    const r = await run("timing check", net.usdc, pay(net.accounts.designer, USDC(10n)));
    for (const k of ["freshness", "baseline", "setup", "execute", "trace", "analyse", "revert", "total"]) {
      assert.equal(typeof r.timingsMs[k], "number", `missing timing ${k}`);
    }
    assert.ok(r.timingsMs.total! > 0);
  });
});
