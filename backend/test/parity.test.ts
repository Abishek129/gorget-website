// Step 11: the Rust simulator (gorget-rs, revm in-process) must give the SAME result as the TS
// simulator (Anvil fork) for the same transaction on the same chain. Every field is compared except
// timings / fork bookkeeping, and the "before" value of the guard's own approval slot (it is a
// timestamp that each simulator writes itself during setup).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, encodePacked, parseAbi, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { startLocalnet, safeAbi, erc20Abi, type Localnet } from "./helpers/localnet.js";
import { Simulator, type SimResult } from "../src/simulate.js";
import { MULTISEND_CALL_ONLY, type SafeTx } from "../src/safe.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUST_BIN = join(REPO, "gorget-rs", "target", "release", process.platform === "win32" ? "gorget-sim-cli.exe" : "gorget-sim-cli");

let net: Localnet, ts: Simulator, rust: ChildProcess;
const waiting: ((line: string) => void)[] = [];
const timing: { name: string; ts: number; rs: number; rsRequests: number }[] = [];
const USDC = (n: bigint) => n * 10n ** 6n;

before(async () => {
  if (!existsSync(RUST_BIN)) throw new Error(`build the Rust simulator first: cd gorget-rs && cargo build --release (${RUST_BIN})`);
  net = await startLocalnet();
  ts = new Simulator({ chains: net.chains, guard: net.guard });
  rust = spawn(RUST_BIN, [], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: rust.stdout! }).on("line", (l) => waiting.shift()?.(l));
}, { timeout: 300_000 });
after(() => {
  console.log("\n| case | TS (Anvil) ms | Rust (revm) ms | Rust RPC requests |\n|---|---|---|---|");
  for (const t of timing) console.log(`| ${t.name} | ${t.ts} | ${t.rs} | ${t.rsRequests} |`);
  rust?.kill();
  net?.stop();
});

function rustSim(tx: SafeTx): Promise<any> {
  const req = {
    rpcUrl: net.realUrl, guard: net.guard, safe: net.safe,
    tx: {
      to: tx.to, value: tx.value.toString(), data: tx.data, operation: tx.operation, safeTxGas: tx.safeTxGas.toString(),
      baseGas: tx.baseGas.toString(), gasPrice: tx.gasPrice.toString(), gasToken: tx.gasToken, refundReceiver: tx.refundReceiver,
      nonce: tx.nonce.toString(),
    },
  };
  return new Promise((res) => {
    waiting.push((l) => res(JSON.parse(l)));
    rust.stdin!.write(JSON.stringify(req) + "\n");
  });
}

/** TS result → the JSON shape the Rust simulator prints (bigints as decimal strings). */
function fromTs(r: SimResult): any {
  if (!r.ok) return { ok: false, error: r.error };
  const s = (v: bigint) => v.toString();
  const cfg = (c: typeof r.configBefore) => ({
    singleton: c.singleton, ownerCount: s(c.ownerCount), threshold: s(c.threshold), nonce: s(c.nonce), guard: c.guard, fallbackHandler: c.fallbackHandler,
  });
  return {
    ok: true, safeTxHash: r.safeTxHash, executed: r.executed, revertReason: r.revertReason,
    ethOut: r.ethOut.map((m) => ({ ...m, value: s(m.value) })), ethIn: r.ethIn.map((m) => ({ ...m, value: s(m.value) })),
    safeEthDelta: s(r.safeEthDelta),
    tokenTransfers: r.tokenTransfers.map((t) => ({ ...t, value: s(t.value) })),
    approvals: r.approvals.map((a) => (a.kind === "approval" ? { ...a, value: s(a.value) } : a)),
    storageChanges: r.storageChanges, codeChanges: r.codeChanges,
    configBefore: cfg(r.configBefore), configAfter: cfg(r.configAfter), owners: r.owners, modules: r.modules,
    unsupported: r.unsupported, gasUsed: s(r.gasUsed),
  };
}
/** Drop fields that legitimately differ; sort storage changes the same way. */
function comparable(x: any): any {
  if (!x.ok) return { ok: false, error: x.error };
  const { forkBlock, forkWasReset, timingsMs, rpcRequests, ...rest } = x;
  void forkBlock; void forkWasReset; void timingsMs; void rpcRequests;
  rest.storageChanges = [...rest.storageChanges]
    .map((c: any) => (c.label === "approvals[thisTx]" ? { ...c, before: "(timestamp written by the simulator)" } : c))
    .sort((a: any, b: any) => (a.address.toLowerCase() + a.slot).localeCompare(b.address.toLowerCase() + b.slot));
  return rest;
}

async function compare(name: string, tx: SafeTx) {
  const a = await ts.simulate(net.safe, tx);
  const b = await rustSim(tx);
  timing.push({ name, ts: a.timingsMs.total ?? -1, rs: b.timingsMs?.total ?? -1, rsRequests: b.rpcRequests ?? 0 });
  assert.deepEqual(comparable(b), comparable(fromTs(a)), `${name}: Rust and TS simulators disagree`);
  return { ts: a, rs: b };
}

const tx = (to: Address, data: Hex, op: 0 | 1 = 0, value = 0n) => net.txOf(to, data, op, value);
const pay = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
const safeCall = (fn: "setGuard" | "changeThreshold" | "addOwnerWithThreshold" | "enableModule", args: readonly unknown[]) =>
  encodeFunctionData({ abi: safeAbi, functionName: fn, args: args as never });
const msEntry = (to: Address, value: bigint, data: Hex) =>
  encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, to, value, BigInt((data.length - 2) / 2), data]);
const multiSend = (entries: Hex[]) =>
  encodeFunctionData({ abi: parseAbi(["function multiSend(bytes transactions)"]), functionName: "multiSend", args: [`0x${entries.map((e) => e.slice(2)).join("")}`] });

describe("Rust simulator = TS simulator", () => {
  test("control payment", async () => {
    const r = await compare("control payment", await tx(net.usdc, pay(net.accounts.designer, USDC(8_000n))));
    assert.equal(r.rs.executed, true);
  });
  test("Bybit replay", async () => {
    const data = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256)"]), functionName: "transfer", args: [net.drainImpl, 0n] });
    const r = await compare("Bybit replay", await tx(net.slotWriter, data, 1));
    assert.ok(r.rs.storageChanges.some((c: any) => c.label === "singleton"));
  });
  test("setGuard(0)", async () => { await compare("setGuard(0)", await tx(net.safe, safeCall("setGuard", [zeroAddress]))); });
  test("changeThreshold(1)", async () => { await compare("changeThreshold(1)", await tx(net.safe, safeCall("changeThreshold", [1n]))); });
  test("add attacker as owner", async () => { await compare("addOwner(attacker,1)", await tx(net.safe, safeCall("addOwnerWithThreshold", [net.accounts.attacker, 1n]))); });
  test("enable attacker module", async () => { await compare("enableModule(attacker)", await tx(net.safe, safeCall("enableModule", [net.accounts.attacker]))); });
  test("approve(attacker)", async () => {
    await compare("approve(attacker)", await tx(net.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [net.accounts.attacker, USDC(1_000_000n)] })));
  });
  test("1 ETH payment", async () => { await compare("1 ETH payment", await tx(net.accounts.designer, "0x", 0, parseEther("1"))); });
  test("ETH inside MultiSend", async () => {
    const data = multiSend([msEntry(net.accounts.designer, parseEther("0.5"), "0x"), msEntry(net.accounts.payroll, parseEther("0.25"), "0x")]);
    const r = await compare("ETH in MultiSend", await tx(MULTISEND_CALL_ONLY, data, 1));
    assert.equal(r.rs.ethOut.length, 2);
  });
  test("overspend (GS013)", async () => {
    const r = await compare("overspend (GS013)", await tx(net.usdc, pay(net.accounts.designer, USDC(2_000_000n))));
    assert.equal(r.rs.revertReason, "GS013");
  });
  test("gas refund to attacker", async () => {
    const base = await tx(net.usdc, pay(net.accounts.designer, USDC(100n)));
    const r = await compare("gas refund", { ...base, gasPrice: 1n, refundReceiver: net.accounts.attacker });
    assert.ok(r.rs.ethOut.some((m: any) => m.to === net.accounts.attacker), "refund payment traced");
  });
  test("scheduleRemoval hidden in MultiSend", async () => {
    const sched = encodeFunctionData({ abi: parseAbi(["function scheduleRemoval()"]), functionName: "scheduleRemoval" });
    const data = multiSend([msEntry(net.usdc, 0n, pay(net.accounts.designer, USDC(100n))), msEntry(net.guard, 0n, sched)]);
    const r = await compare("hidden scheduleRemoval", await tx(MULTISEND_CALL_ONLY, data, 1));
    assert.ok(r.rs.storageChanges.some((c: any) => c.label === "removalReadyAt"));
  });
  test("wrong nonce", async () => {
    const base = await tx(net.usdc, pay(net.accounts.designer, 1n));
    const r = await compare("wrong nonce", { ...base, nonce: base.nonce + 1n });
    assert.equal(r.rs.ok, false);
  });
  test("warm speed: the same payment 10 more times", async () => {
    const t = await tx(net.usdc, pay(net.accounts.designer, USDC(8_000n)));
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < 10; i++) {
      a.push((await ts.simulate(net.safe, t)).timingsMs.total!);
      b.push((await rustSim(t)).timingsMs.total);
    }
    const med = (x: number[]) => [...x].sort((p, q) => p - q)[Math.floor(x.length / 2)]!;
    timing.push({ name: "warm median (10 runs)", ts: med(a), rs: med(b), rsRequests: 0 });
  });
});
