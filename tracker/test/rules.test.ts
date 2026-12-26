// Step 37 tests: rule sorting on real Base mainnet receipts (fixtures saved by test/capture.ts) plus constructed cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, hashTypedData, keccak256, parseAbi, size, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { decodeSafeModuleTransaction, insideOwnerExec, inputUnitLogs, moduleUnitLogs, ownerRange, readInput, splitModuleUnits, splitUnits, type RawLog } from "../src/units.ts";
import { BASE, ETHEREUM, MAX_UINT160, PERMIT2, SEL, TOPIC } from "../src/config.ts";
import { decodeSafeTxEvent, unpackMultiSend, type SafeTx } from "../src/decode.ts";
import { approvalsOf, classify, classifyModule, genuineSafeAt, isUnlimited, labelOf, logApprovals, outflowsOf, unitLogs, type Log } from "../src/rules.ts";

type Fx = { txHash: string; logs: Log[] };
const load = (n: string): Fx => {
  const f = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", `${n}.json`), "utf8"));
  return { ...f, logs: f.logs.map((l: any) => ({ ...l, address: getAddress(l.address) })) };
};
/** Every Safe tx in a real receipt, with its rule flags (supply lookups answered from `supply`). */
function run(n: string, supply: bigint | null = 1n << 254n) {
  const fx = load(n);
  return fx.logs.filter((l) => l.topics[0] === TOPIC.SafeMultiSigTransaction).map((ev) => {
    const tx = decodeSafeTxEvent(ev.data);
    const { logs, executed } = unitLogs(fx.logs, ev.address, ev.logIndex);
    const totalSupply = new Map(approvalsOf(tx, BASE, logs, ev.address).map((g) => [g.token.toLowerCase(), supply]));
    const flags = classify({ safe: ev.address, tx, unitLogs: logs, executed: executed === true, totalSupply }, BASE);
    return { tx, logs, executed, flags, rules: [...new Set(flags.map((f) => f.rule))].sort(), out: outflowsOf({ safe: ev.address, tx, unitLogs: logs, executed: executed === true }, BASE) };
  });
}

test("real: a plain payment is not flagged", () => {
  const [u] = run("plain");
  assert.equal(u!.executed, true);
  assert.deepEqual(u!.rules, []);
});

test("real: a batch through Safe's own MultiSend is unpacked and not flagged", () => {
  const [u] = run("batch");
  assert.equal(u!.tx.operation, 1);
  assert.ok(unpackMultiSend(u!.tx.data).length >= 1);
  assert.deepEqual(u!.rules.filter((r) => r === "R2"), []);
});

test("real: delegatecall to an unknown contract → R2", () => {
  const [u] = run("r2");
  assert.ok(u!.rules.includes("R2"));
});

test("real: unlimited approval → R10 + R14", () => {
  const [u] = run("r14");
  assert.deepEqual(u!.rules, ["R10", "R14"]);
});

test("real: limited approval → R10 only; the same approval with unreadable supply → also R14 (fail closed)", () => {
  assert.deepEqual(run("r10")[0]!.rules, ["R10"]);
  assert.deepEqual(run("r10", null)[0]!.rules, ["R10", "R14"]);
});

test("real: owner change → R4", () => {
  assert.ok(run("r4")[0]!.rules.includes("R4"));
});

test("real: gas-refund fields → R0", () => {
  assert.ok(run("r0")[0]!.rules.includes("R0"));
});

// ---- Step 37b: real cases found in the 24 h run hand-check ----
type Fx37b = Fx & { safeBefore: { code: Hex; slot0: Hex }; slot0After: Hex };
const load37b = (n: string) => load(n) as Fx37b;

test("real: official v1.5.0 upgrade → R2 + R3 + R5, labelled 'official Safe upgrade'", () => {
  const fx = load37b("upgrade");
  assert.ok(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, BASE), "a v1.4.1 Safe before the upgrade is genuine");
  const ev = fx.logs.find((l) => l.topics[0] === TOPIC.SafeMultiSigTransaction)!;
  const tx = decodeSafeTxEvent(ev.data);
  const { logs, executed } = unitLogs(fx.logs, ev.address, ev.logIndex);
  const flags = classify({ safe: ev.address, tx, unitLogs: logs, executed: executed === true, slot0Before: fx.safeBefore.slot0, slot0After: fx.slot0After, totalSupply: new Map() }, BASE);
  assert.deepEqual([...new Set(flags.map((f) => f.rule))].sort(), ["R2", "R3", "R5"]);
  assert.ok(flags.some((f) => f.rule === "R2" && f.what.includes("official upgrade contract")));
  assert.equal(labelOf(tx, BASE), "official Safe upgrade");
});

test("real: a Safe created in the same tx is not genuine (no code at block−1), and no R3 for 'empty → singleton'", () => {
  const fx = load37b("created-in-tx");
  assert.equal(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, BASE), false);
  const ev = fx.logs.find((l) => l.topics[0] === TOPIC.SafeMultiSigTransaction)!;
  const tx = decodeSafeTxEvent(ev.data);
  const { logs } = unitLogs(fx.logs, ev.address, ev.logIndex);
  const flags = classify({ safe: ev.address, tx, unitLogs: logs, executed: true, slot0Before: fx.safeBefore.slot0, slot0After: fx.slot0After, totalSupply: new Map() }, BASE);
  assert.ok(!flags.some((f) => f.rule === "R3"));
  assert.equal(labelOf(tx, BASE), undefined, "an unknown delegatecall target gets no label");
});

test("constructed: genuine-Safe check needs known proxy code AND an official singleton in slot 0", () => {
  const fx = load37b("upgrade");
  const good = fx.safeBefore;
  assert.equal(genuineSafeAt("0x", good.slot0, BASE), false);
  assert.equal(genuineSafeAt(null, good.slot0, BASE), false);
  assert.equal(genuineSafeAt("0x6080", good.slot0, BASE), false); // unknown code
  assert.equal(genuineSafeAt(good.code, `0x${"0".repeat(24)}${"33".repeat(20)}` as Hex, BASE), false); // unknown singleton
  assert.equal(genuineSafeAt(good.code, good.slot0, BASE), true);
});

test("constructed: slot 0 empty before → no R3 (Safe created, not hijacked); real change → R3", () => {
  const t: SafeTx = { to: getAddress(`0x${"44".repeat(20)}`), value: 0n, data: "0x", operation: 1, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: getAddress(`0x${"00".repeat(20)}`), refundReceiver: getAddress(`0x${"00".repeat(20)}`) };
  const base = { safe: getAddress(`0x${"11".repeat(20)}`), tx: t, unitLogs: [], executed: true, totalSupply: new Map() };
  const zero = `0x${"0".repeat(64)}` as Hex, one = `0x${"0".repeat(63)}1` as Hex, two = `0x${"0".repeat(63)}2` as Hex;
  assert.ok(!classify({ ...base, slot0Before: zero, slot0After: one }, BASE).some((f) => f.rule === "R3"));
  assert.ok(!classify({ ...base, slot0Before: "0x", slot0After: one }, BASE).some((f) => f.rule === "R3"));
  assert.ok(classify({ ...base, slot0Before: one, slot0After: two }, BASE).some((f) => f.rule === "R3"));
});

// ---- Step 38c: input route ----
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
type FxIn = Fx37b & { blockNumber: number; chainId: number; safeBefore: { code: Hex; slot0: Hex; nonce: Hex; earlierExecutionsInBlock: number }; tx: { to: string; input: Hex }; execLogIndex: number };

test("real: non-L2 Safe, direct execTransaction → input route; decoded fields match the on-chain safeTxHash", () => {
  const fx = load("input-direct") as unknown as FxIn;
  const raw = fx.logs.map((l) => ({ ...l, transactionHash: fx.txHash, blockNumber: fx.blockNumber, blockTimestamp: 1 })) as RawLog[];
  const { events, inputs } = splitUnits(raw);
  const safe = getAddress(fx.tx.to);
  assert.equal(events.filter((u) => same(u.safe, safe)).length, 0, "no SafeMultiSigTransaction from this Safe");
  const c = inputs.find((u) => same(u.safe, safe))!;
  assert.equal(c.execLogIndex, fx.execLogIndex);
  assert.ok(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, BASE));
  const r = readInput(c, fx.tx);
  assert.ok("tx" in r);
  const t = r.tx;
  // Integrity: EIP-712 SafeTx hash (types from Safe.sol v1.3.0+; domain = chainId + Safe address) with the nonce used.
  const nonce = BigInt(fx.safeBefore.nonce) + BigInt(fx.safeBefore.earlierExecutionsInBlock);
  const h = hashTypedData({
    domain: { chainId: fx.chainId, verifyingContract: safe },
    types: { SafeTx: [
      { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
      { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
      { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
    ] },
    primaryType: "SafeTx",
    message: { ...t, nonce },
  });
  const ex = fx.logs.find((l) => l.logIndex === fx.execLogIndex)!;
  const onchain = (ex.topics.length > 1 ? ex.topics[1] : `0x${ex.data.slice(2, 66)}`)!.toLowerCase(); // v1.4.1 indexed / v1.3.0 in data
  assert.equal(h.toLowerCase(), onchain);
  const { logs, executed } = inputUnitLogs(fx.logs, fx.execLogIndex, ex.topics[0]);
  assert.equal(executed, ex.topics[0] === TOPIC.ExecutionSuccess);
  assert.ok(logs.every((l) => l.logIndex < fx.execLogIndex));
  classify({ safe, tx: t, unitLogs: logs, executed: executed === true, totalSupply: new Map() }, BASE); // runs without error
});

const SAFE_A = getAddress(`0x${"aa".repeat(20)}`);
const RELAY = getAddress(`0x${"bb".repeat(20)}`);
const lg = (address: Address, topic: Hex, logIndex: number, data: Hex = "0x", txHash: Hex = `0x${"01".repeat(32)}`): RawLog => ({ address, topics: [topic], data, logIndex, transactionHash: txHash, blockNumber: 10, blockTimestamp: 1 });
const evData = (t: SafeTx) => encodeAbiParameters(
  [{ type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "bytes" }, { type: "bytes" }],
  [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, "0x", "0x"]);
const execAbi = parseAbi(["function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)"]);
const execInput = (t: SafeTx) => encodeFunctionData({ abi: execAbi, functionName: "execTransaction", args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, "0x"] });

test("constructed: an L2 event + its execution log → one event-route unit, no input candidate (no double count)", () => {
  const t = tx({ to: SPENDER, value: 5n });
  const { events, inputs } = splitUnits([lg(SAFE_A, TOPIC.SafeMultiSigTransaction, 1, evData(t)), lg(TOKEN, TOPIC.Transfer, 2), lg(SAFE_A, TOPIC.ExecutionSuccess, 3)]);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.logIndex, 1);
  assert.equal(inputs.length, 0);
});

test("constructed: execution log only → input candidate; direct call decodes, relayed / other function / two executions → unreadable", () => {
  const t = tx({ to: SPENDER, value: 7n });
  const one = splitUnits([lg(SAFE_A, TOPIC.ExecutionSuccess, 4)]).inputs[0]!;
  assert.equal(one.execsInTx, 1);
  const ok = readInput(one, { to: SAFE_A, input: execInput(t) });
  assert.ok("tx" in ok && ok.tx.value === 7n && same(ok.tx.to, SPENDER));
  assert.deepEqual(readInput(one, { to: RELAY, input: execInput(t) }), { unreadable: "relayed" });
  assert.deepEqual(readInput(one, { to: SAFE_A, input: "0x12345678" }), { unreadable: "not-execTransaction" });
  assert.deepEqual(readInput(one, { to: SAFE_A, input: "0x6a761202dead" }), { unreadable: "decode-error" });
  const two = splitUnits([lg(SAFE_A, TOPIC.ExecutionSuccess, 4), lg(SAFE_A, TOPIC.ExecutionFailure, 9)]).inputs;
  assert.equal(two.length, 2);
  assert.deepEqual(readInput(two[0]!, { to: SAFE_A, input: execInput(t) }), { unreadable: "multiple-executions" });
});

test("constructed: a failed input-route execution is marked failed; its unit logs stop at the execution log", () => {
  const logs: Log[] = [{ address: TOKEN, topics: [TOPIC.Transfer], data: "0x", logIndex: 1 }, { address: SAFE_A, topics: [TOPIC.ExecutionFailure], data: "0x", logIndex: 2 }, { address: TOKEN, topics: [TOPIC.Transfer], data: "0x", logIndex: 3 }];
  const r = inputUnitLogs(logs, 2, TOPIC.ExecutionFailure);
  assert.equal(r.executed, false);
  assert.deepEqual(r.logs.map((l) => l.logIndex), [1]);
});

// ---- constructed cases ----
const SAFE = getAddress("0x1111111111111111111111111111111111111111");
const TOKEN = getAddress("0x2222222222222222222222222222222222222222");
const SPENDER = getAddress("0x3333333333333333333333333333333333333333");
const Z = getAddress("0x0000000000000000000000000000000000000000");
const erc20 = parseAbi(["function approve(address,uint256)", "function setApprovalForAll(address,bool)", "function multiSend(bytes)", "function approve(address,address,uint160,uint48)"]);
const tx = (p: Partial<SafeTx>): SafeTx => ({ to: TOKEN, value: 0n, data: "0x", operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: Z, refundReceiver: Z, ...p });
const facts = (t: SafeTx, extra: Partial<Parameters<typeof classify>[0]> = {}) => classify({ safe: SAFE, tx: t, unitLogs: [], executed: true, totalSupply: new Map([[TOKEN.toLowerCase(), 1_000_000n]]), ...extra }, BASE);
const item = (op: number, to: Address, value: bigint, data: Hex) => encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [op, to, value, BigInt(size(data)), data]);

test("constructed: slot 0 changed → R3", () => {
  const f = facts(tx({ operation: 1, to: SPENDER }), { slot0Before: "0x01", slot0After: "0x02" });
  assert.ok(f.some((x) => x.rule === "R3"));
  assert.ok(f.some((x) => x.rule === "R2"));
});

test("constructed: revoking an approval (amount 0) is not flagged", () => {
  assert.deepEqual(facts(tx({ data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [SPENDER, 0n] }) })), []);
});

test("constructed: approval above total supply → R14; below → R10 only", () => {
  const hi = facts(tx({ data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [SPENDER, 1_000_001n] }) }));
  const lo = facts(tx({ data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [SPENDER, 999n] }) }));
  assert.deepEqual([...new Set(hi.map((x) => x.rule))], ["R10", "R14"]);
  assert.deepEqual(lo.map((x) => x.rule), ["R10"]);
});

test("constructed: approval hidden inside an official MultiSend batch is found", () => {
  const inner = encodeFunctionData({ abi: erc20, functionName: "approve", args: [SPENDER, (1n << 256n) - 1n] });
  const data = encodeFunctionData({ abi: erc20, functionName: "multiSend", args: [item(0, TOKEN, 0n, inner)] });
  const f = facts(tx({ operation: 1, to: BASE.batchingContracts[0]!, data }));
  assert.deepEqual([...new Set(f.map((x) => x.rule))], ["R10", "R14"]);
});

test("constructed: delegatecall inside a batch → R2", () => {
  const data = encodeFunctionData({ abi: erc20, functionName: "multiSend", args: [item(1, SPENDER, 0n, "0x")] });
  assert.ok(facts(tx({ operation: 1, to: BASE.batchingContracts[0]!, data })).some((x) => x.rule === "R2"));
});

test("constructed: Permit2 max amount and setApprovalForAll are unlimited", () => {
  assert.ok(isUnlimited({ kind: "permit2", token: TOKEN, spender: SPENDER, amount: MAX_UINT160 }, 10n ** 30n));
  assert.ok(isUnlimited({ kind: "nft-all", token: TOKEN, spender: SPENDER, amount: 1n }, 5n));
  const p2 = facts(tx({ to: PERMIT2, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [TOKEN, SPENDER, MAX_UINT160, 0] }) }));
  assert.ok(p2.some((x) => x.rule === "R14"));
});

test("constructed: a failed execution moves nothing; a missing end marker is reported as unknown", () => {
  const out = outflowsOf({ safe: SAFE, tx: tx({ value: 5n, to: SPENDER }), unitLogs: [], executed: false }, BASE);
  assert.equal(out.eth, 0n);
  assert.equal(unitLogs([{ address: SAFE, topics: [TOPIC.SafeMultiSigTransaction], data: "0x", logIndex: 0 }], SAFE, 0).executed, null);
});

test("constructed: ERC-20 transfers out of the Safe are summed; incoming ones are not", () => {
  const w = (a: Address) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
  const amt = encodeAbiParameters([{ type: "uint256" }], [7n]);
  const logs: Log[] = [
    { address: TOKEN, topics: [TOPIC.Transfer, w(SAFE), w(SPENDER)], data: amt, logIndex: 1 },
    { address: TOKEN, topics: [TOPIC.Transfer, w(SPENDER), w(SAFE)], data: amt, logIndex: 2 },
  ];
  const out = outflowsOf({ safe: SAFE, tx: tx({}), unitLogs: logs, executed: true }, BASE);
  assert.equal(out.tokens.get(TOKEN.toLowerCase()), 7n);
});

// ---- Step 38d: Ethereum ----
const SAFE_TX_TYPES = { SafeTx: [
  { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
  { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
  { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
] } as const;

/** Reads a real Ethereum direct-call fixture through the input route and checks the safeTxHash against the execution
 *  log. Safe < v1.3.0 signs with domain EIP712Domain(address verifyingContract) (no chainId); v1.3.0+ adds chainId. */
function ethInput(name: string, withChainId: boolean) {
  const fx = load(name) as unknown as FxIn & { version: string };
  const raw = fx.logs.map((l) => ({ ...l, transactionHash: fx.txHash, blockNumber: fx.blockNumber, blockTimestamp: 1 })) as RawLog[];
  const safe = getAddress(fx.tx.to);
  const c = splitUnits(raw).inputs.find((u) => same(u.safe, safe))!;
  const r = readInput(c, fx.tx);
  assert.ok("tx" in r);
  const nonce = BigInt(fx.safeBefore.nonce) + BigInt(fx.safeBefore.earlierExecutionsInBlock);
  const h = hashTypedData({ domain: withChainId ? { chainId: 1, verifyingContract: safe } : { verifyingContract: safe }, types: SAFE_TX_TYPES, primaryType: "SafeTx", message: { ...r.tx, nonce } });
  const ex = fx.logs.find((l) => l.logIndex === fx.execLogIndex)!;
  const onchain = (ex.topics.length > 1 ? ex.topics[1] : `0x${ex.data.slice(2, 66)}`)!.toLowerCase();
  return { fx, safe, tx: r.tx, hashOk: h.toLowerCase() === onchain };
}

test("real Ethereum: v1.1.1 Safe, direct execTransaction → genuine on Ethereum only; safeTxHash matches (domain without chainId)", () => {
  const { fx, hashOk } = ethInput("eth-input-old", false);
  assert.equal(fx.version, "v1.1.1");
  assert.ok(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, ETHEREUM));
  assert.equal(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, BASE), false, "v1.1.1 is not on Base's lists");
  assert.ok(hashOk);
});

test("real Ethereum: v1.3.0 non-L2 Safe, direct execTransaction → genuine; safeTxHash matches (domain with chainId 1)", () => {
  const { fx, safe, tx: t, hashOk } = ethInput("eth-input-v130", true);
  assert.ok(genuineSafeAt(fx.safeBefore.code, fx.safeBefore.slot0, ETHEREUM));
  assert.ok(hashOk);
  const { logs, executed } = inputUnitLogs(fx.logs, fx.execLogIndex, fx.logs.find((l) => l.logIndex === fx.execLogIndex)!.topics[0]);
  classify({ safe, tx: t, unitLogs: logs, executed: executed === true, totalSupply: new Map() }, ETHEREUM); // runs without error
});

test("constructed: setFallbackHandler selector; old Safes' event-less fallback-handler change → R5 (direct or in a batch), once", () => {
  assert.equal(SEL.setFallbackHandler, toFunctionSelector("setFallbackHandler(address)"));
  const fbAbi = parseAbi(["function setFallbackHandler(address)", "function multiSend(bytes)"]);
  const setFb = encodeFunctionData({ abi: fbAbi, functionName: "setFallbackHandler", args: [SPENDER] });
  const r5 = (fl: { rule: string }[]) => fl.filter((x) => x.rule === "R5").length;
  const run5 = (t: SafeTx, extra: Partial<Parameters<typeof classify>[0]> = {}) =>
    classify({ safe: SAFE, tx: t, unitLogs: [], executed: true, totalSupply: new Map(), ...extra }, ETHEREUM);
  assert.equal(r5(run5(tx({ to: SAFE, data: setFb }))), 1, "direct self-call");
  assert.equal(r5(run5(tx({ to: SAFE, data: setFb }), { executed: false })), 0, "failed: nothing changed");
  assert.equal(r5(run5(tx({ to: TOKEN, data: setFb }))), 0, "a call to another contract is not the Safe's own setting");
  const batch = encodeFunctionData({ abi: fbAbi, functionName: "multiSend", args: [item(0, SAFE, 0n, setFb)] });
  assert.equal(r5(run5(tx({ operation: 1, to: ETHEREUM.batchingContracts[0]!, data: batch }))), 1, "inside the v1.1.1 MultiSend");
  const ev: Log = { address: SAFE, topics: [TOPIC.ChangedFallbackHandler], data: "0x", logIndex: 1 };
  assert.equal(r5(run5(tx({ to: SAFE, data: setFb }), { unitLogs: [ev] })), 1, "v1.3.0+: event and call → one flag");
});

test("config: Ethereum has the v1.1.1 MultiSend first, 64 confirmations; Base unchanged at 10", () => {
  assert.ok(same(ETHEREUM.batchingContracts[0]!, "0x8D29bE29923b68abfDD21e541b9374737B49cdAD"));
  assert.equal(ETHEREUM.confirmations, 64);
  assert.equal(BASE.confirmations, 10);
});

// ---- Step 38e: approvals that end at 0 in the same tx ----
test("real Ethereum: approve → use → approve 0 in one batch → no R10, R0 kept", () => {
  const fx = load("eth-approve-reset") as unknown as FxIn;
  const safe = getAddress(fx.tx.to);
  const raw = fx.logs.map((l) => ({ ...l, transactionHash: fx.txHash, blockNumber: fx.blockNumber, blockTimestamp: 1 })) as RawLog[];
  const c = splitUnits(raw).inputs.find((u) => same(u.safe, safe))!;
  const r = readInput(c, fx.tx);
  assert.ok("tx" in r);
  const { logs, executed } = inputUnitLogs(fx.logs, fx.execLogIndex, fx.logs.find((l) => l.logIndex === fx.execLogIndex)!.topics[0]);
  const flags = classify({ safe, tx: r.tx, unitLogs: logs, executed: executed === true, totalSupply: new Map() }, ETHEREUM);
  const rules = [...new Set(flags.map((f) => f.rule))].sort();
  assert.deepEqual(rules, ["R0"]);
});

test("constructed: approval logs decide only when they end at 0 for this Safe, token and spender", () => {
  const w = (a: Address) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
  const amt = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]);
  const OTHER = getAddress("0x4444444444444444444444444444444444444444");
  const ap = (token: Address, owner: Address, spender: Address, n: bigint, i: number): Log => ({ address: token, topics: [TOPIC.Approval, w(owner), w(spender)], data: amt(n), logIndex: i });
  const t = tx({ data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [SPENDER, 500n] }) });
  const r10 = (unitLogs: Log[]) => facts(t, { unitLogs }).some((x) => x.rule === "R10");
  assert.equal(r10([ap(TOKEN, SAFE, SPENDER, 500n, 1), ap(TOKEN, SAFE, SPENDER, 0n, 5)]), false, "reset to 0 → not flagged");
  assert.equal(r10([ap(TOKEN, SAFE, SPENDER, 0n, 1), ap(TOKEN, SAFE, SPENDER, 7n, 5)]), true, "ends above 0 → flagged");
  assert.equal(r10([]), true, "no log → flagged (fail closed)");
  assert.equal(r10([ap(TOKEN, SAFE, OTHER, 0n, 5)]), true, "another spender's log doesn't count");
  assert.equal(r10([ap(TOKEN, OTHER, SPENDER, 0n, 5)]), true, "another owner's log doesn't count");
  assert.equal(r10([ap(OTHER, SAFE, SPENDER, 0n, 5)]), true, "another token's log doesn't count");
  assert.equal(r10([{ address: TOKEN, topics: [TOPIC.Approval, w(SAFE), w(SPENDER)], data: "0x", logIndex: 5 }]), true, "unreadable value → flagged");
});

// ---- Step 38f: module executions ----
const modFx = (n: string) => { const f = load(n); return { ...f, units: splitModuleUnits(f.logs as unknown as RawLog[]) }; };

test("38f: module event topics match their signatures", () => {
  assert.equal(keccak256(toHex("ExecutionFromModuleSuccess(address)")), TOPIC.ExecutionFromModuleSuccess);
  assert.equal(keccak256(toHex("ExecutionFromModuleFailure(address)")), TOPIC.ExecutionFromModuleFailure);
  assert.equal(keccak256(toHex("SafeModuleTransaction(address,address,uint256,bytes,uint8)")), TOPIC.SafeModuleTransaction);
  assert.equal(keccak256(toHex("ApprovalForAll(address,address,bool)")), TOPIC.ApprovalForAll);
  assert.equal(toFunctionSelector("getModulesPaginated(address,uint256)"), SEL.getModulesPaginated);
});

test("38f real (Base, L2): nested module executions split into 2 units with call details; never counted as normal executions", () => {
  const f = modFx("base-module-l2");
  assert.equal(f.units.length, 2);
  assert.deepEqual(splitUnits(f.logs as unknown as RawLog[]), { events: [], inputs: [] });
  const inner = f.units.find((u) => u.logIndex === 76)!, outer = f.units.find((u) => u.logIndex === 77)!;
  assert.equal(inner.startAfter, 74); // its SafeModuleTransaction
  assert.equal(inner.call?.data.slice(0, 10), "0xa9059cbb"); // USDC transfer
  assert.equal(outer.call?.to, inner.module); // the outer Safe's module calls the inner Safe's module
  for (const u of f.units) {
    const flags = classifyModule({ safe: u.safe, module: u.module, call: u.call, unitLogs: moduleUnitLogs(f.logs, u), executed: u.executed, totalSupply: new Map() }, BASE);
    assert.deepEqual(flags, []);
  }
  // the outer unit contains the inner Transfer, but it isn't from the outer Safe: no outflow for it
  const o = outflowsOf({ safe: outer.safe, tx: { ...outer.call!, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: outer.safe, refundReceiver: outer.safe }, unitLogs: moduleUnitLogs(f.logs, outer), executed: true }, BASE);
  assert.equal(o.tokens.size, 0);
});

test("38f real (non-L2): units without call details; consecutive executions get consecutive log ranges", () => {
  const b = modFx("base-module-nol2");
  assert.equal(b.units.length, 1);
  assert.equal(b.units[0]!.call, null);
  assert.equal(b.units[0]!.startAfter, -1);
  const e = modFx("eth-module-nol2");
  assert.equal(e.units.length, 5);
  assert.deepEqual(e.units.map((u) => [u.startAfter, u.logIndex]), [[-1, 21], [21, 24], [24, 26], [26, 28], [28, 29]]);
  assert.equal(moduleUnitLogs(e.logs, e.units[4]!).length, 0);
  assert.deepEqual(splitUnits(e.logs as unknown as RawLog[]), { events: [], inputs: [] });
});

test("38f: normal Safe executions produce no module units", () => {
  for (const n of ["plain", "batch", "eth-input-old", "eth-input-v130", "eth-approve-reset"]) assert.equal(splitModuleUnits(load(n).logs as unknown as RawLog[]).length, 0, n);
});

// constructed module cases
const SAFE_M = getAddress("0x1111111111111111111111111111111111111111");
const MOD = getAddress("0x2222222222222222222222222222222222222222");
const TOK = getAddress("0x3333333333333333333333333333333333333333");
const SPD = getAddress("0x4444444444444444444444444444444444444444");
const t32 = (a: Address) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
const u256 = (n: bigint) => toHex(n, { size: 32 });
const smt = (to: Address, op: number, module = MOD): Hex => encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "uint8" }], [module, to, 0n, "0x", op]);
const raw = (logIndex: number, address: Address, topics: Hex[], data: Hex = "0x", tx: Hex = `0x${"ab".repeat(32)}`): RawLog => ({ address, topics, data, logIndex, transactionHash: tx, blockNumber: 1 });
const approvalLog = (li: number, amount: Hex): Log => ({ address: TOK, topics: [TOPIC.Approval, t32(SAFE_M), t32(SPD)], data: amount, logIndex: li });
const mf = (over: Partial<Parameters<typeof classifyModule>[0]>) => classifyModule({ safe: SAFE_M, module: MOD, call: null, unitLogs: [], executed: true, totalSupply: new Map([[TOK.toLowerCase(), 1000n]]), ...over }, BASE);

test("38f: decodeSafeModuleTransaction reads the L2 event and rejects a bad operation", () => {
  const d = decodeSafeModuleTransaction(smt(TOK, 1));
  assert.equal(d.module, MOD); assert.equal(d.call.to, TOK); assert.equal(d.call.operation, 1);
  assert.throws(() => decodeSafeModuleTransaction(smt(TOK, 2)));
});

test("38f: an L2 event from a different module gives no call details", () => {
  const us = splitModuleUnits([raw(0, SAFE_M, [TOPIC.SafeModuleTransaction], smt(TOK, 0, SPD)), raw(1, SAFE_M, [TOPIC.ExecutionFromModuleSuccess, t32(MOD)])]);
  assert.equal(us.length, 1); assert.equal(us[0]!.call, null); assert.equal(us[0]!.module, MOD);
  const ok = splitModuleUnits([raw(0, SAFE_M, [TOPIC.SafeModuleTransaction], smt(TOK, 0)), raw(1, SAFE_M, [TOPIC.ExecutionFromModuleFailure, t32(MOD)])]);
  assert.equal(ok[0]!.executed, false); assert.equal(ok[0]!.call?.to, TOK);
});

test("38f: module rules: R2 unknown delegatecall, R3 slot 0 change (also without call details)", () => {
  assert.deepEqual(mf({ call: { to: TOK, value: 0n, data: "0x", operation: 1 } }).map((x) => x.rule), ["R2"]);
  const ms = encodeFunctionData({ abi: parseAbi(["function multiSend(bytes)"]), args: [encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, TOK, 0n, 0n, "0x"])] });
  for (const c of BASE.batchingContracts) assert.deepEqual(mf({ call: { to: c, value: 0n, data: ms, operation: 1 } }).map((x) => x.rule), [], c);
  assert.deepEqual(mf({ call: { to: BASE.batchingContracts[0]!, value: 0n, data: "0x", operation: 1 } }).map((x) => x.rule), ["R2"]); // unreadable batch: fail closed
  const s0 = u256(0x29fcb43b46531bca003ddc8fcb67ffe91900c762n), s1 = u256(0xdeadn);
  assert.deepEqual(mf({ slot0Before: s0, slot0After: s1 }).map((x) => x.rule), ["R3"]);
  assert.deepEqual(mf({ slot0Before: s0, slot0After: s0 }).map((x) => x.rule), []);
});

test("38f: module rules from logs: config events, approvals (last value counts), not executed → none", () => {
  const thr: Log = { address: SAFE_M, topics: [TOPIC.ChangedThreshold ?? keccak256(toHex("ChangedThreshold(uint256)"))], data: u256(1n), logIndex: 1 };
  assert.ok(mf({ unitLogs: [thr] }).some((x) => x.rule === "R4"));
  assert.deepEqual(mf({ unitLogs: [approvalLog(1, u256(10n))] }).map((x) => x.rule), ["R10"]);
  assert.deepEqual(mf({ unitLogs: [approvalLog(1, u256((1n << 256n) - 1n))] }).map((x) => x.rule), ["R10", "R14"]);
  assert.deepEqual(mf({ unitLogs: [approvalLog(1, u256((1n << 256n) - 1n)), approvalLog(2, u256(0n))] }).map((x) => x.rule), []);
  assert.deepEqual(mf({ unitLogs: [approvalLog(1, "0x1234")] }).map((x) => x.rule), ["R10", "R14"]); // unreadable → fail closed
  const all: Log = { address: TOK, topics: [TOPIC.ApprovalForAll, t32(SAFE_M), t32(SPD)], data: u256(1n), logIndex: 1 };
  assert.deepEqual(mf({ unitLogs: [all] }).map((x) => x.rule), ["R10", "R14"]); // all NFTs = unlimited, as in the normal path
  assert.deepEqual(mf({ executed: false, unitLogs: [thr, approvalLog(2, u256(10n))] }), []);
  // someone else's approval is ignored
  assert.equal(logApprovals(SAFE_M, [{ ...approvalLog(1, u256(10n)), topics: [TOPIC.Approval, t32(SPD), t32(SAFE_M)] }]).length, 0);
});
// Step 38f hand-check findings, on the real txs
const modFlags = (n: string, chain = ETHEREUM) => {
  const f = load(n);
  const raw = f.logs as unknown as RawLog[];
  const split = splitUnits(raw);
  const ranges = [...split.events, ...split.inputs].map((u) => ownerRange({ ...u, execLogIndex: "execLogIndex" in u ? u.execLogIndex : undefined }, f.logs));
  return splitModuleUnits(raw).map((u) => {
    const inside = insideOwnerExec(u, ranges);
    const ul = moduleUnitLogs(f.logs, u);
    const totalSupply = new Map(logApprovals(u.safe, ul).map((g) => [g.token.toLowerCase(), 1n << 254n]));
    const flags = classifyModule({ safe: u.safe, module: u.module, call: u.call, unitLogs: ul, executed: u.executed, totalSupply, txLogs: f.logs, insideOwnerExec: inside }, chain);
    const perUnit = classifyModule({ safe: u.safe, module: u.module, call: u.call, unitLogs: ul, executed: u.executed, totalSupply }, chain);
    return { u, inside, rules: [...new Set(flags.map((x) => x.rule))].sort(), perUnitRules: [...new Set(perUnit.map((x) => x.rule))].sort() };
  });
};

test("38f real: an approval granted by one module call and reset to 0 by a later one in the same tx is not flagged", () => {
  const us = modFlags("eth-module-reset");
  assert.equal(us.length, 4);
  const granting = us.find((x) => x.u.logIndex === 39)!;
  assert.deepEqual(granting.perUnitRules, ["R10"]); // judged alone, the unit leaves a permission...
  assert.deepEqual(granting.rules, []); // ...but at the end of the tx it is 0
  assert.ok(us.every((x) => x.rules.length === 0 && !x.inside));
});

test("38f real: a module call inside an owner-signed execTransaction keeps only R2; its logs are judged by the owner-signed unit", () => {
  const f = load("eth-module-nested");
  const split = splitUnits(f.logs as unknown as RawLog[]);
  assert.equal(split.inputs.length, 1); // the owner-signed execution (input route)
  const us = modFlags("eth-module-nested");
  assert.equal(us.length, 1);
  assert.equal(us[0]!.inside, true);
  assert.ok(us[0]!.perUnitRules.includes("R5")); // judged alone it would take the outer tx's "module enabled"
  assert.deepEqual(us[0]!.rules, []);
});

test("38f real: an L2 module delegatecall to a non-Safe contract is R2 (3 module calls, not inside an owner-signed tx)", () => {
  const us = modFlags("eth-module-delegatecall");
  assert.equal(us.length, 3);
  for (const x of us) { assert.equal(x.inside, false); assert.equal(x.u.call?.operation, 1); assert.ok(x.rules.includes("R2")); }
  assert.deepEqual(us.find((x) => x.u.logIndex === 576)!.rules, ["R10", "R2"]); // its own USDC approval (85 USDC) stays at the end
});

test("38f: insideOwnerExec needs the same Safe and tx, strictly inside the range", () => {
  const S = getAddress("0x1111111111111111111111111111111111111111"), T: Hex = `0x${"ab".repeat(32)}`;
  const r = [{ safe: S, txHash: T, start: 5, end: 10 }];
  assert.equal(insideOwnerExec({ safe: S, txHash: T, logIndex: 7 }, r), true);
  assert.equal(insideOwnerExec({ safe: S, txHash: T, logIndex: 4 }, r), false);
  assert.equal(insideOwnerExec({ safe: S, txHash: T, logIndex: 11 }, r), false);
  assert.equal(insideOwnerExec({ safe: getAddress("0x2222222222222222222222222222222222222222"), txHash: T, logIndex: 7 }, r), false);
  assert.equal(insideOwnerExec({ safe: S, txHash: `0x${"cd".repeat(32)}`, logIndex: 7 }, r), false);
});
test("38f: rate-limit errors are retried, never accepted as 'no value'", async () => {
  const { isTransient } = await import("../src/rpc.ts");
  assert.equal(isTransient({ code: 429, message: "Your app has exceeded its compute units per second capacity" }), true);
  assert.equal(isTransient({ code: -32005, message: "x" }), true);
  assert.equal(isTransient({ code: -32000, message: "100/second request limit reached" }), true);
  assert.equal(isTransient({ code: 3, message: "execution reverted" }), false);
  assert.equal(isTransient({ code: -32000, message: "execution reverted" }), false);
});