// Step 8: rules + policy unit tests with hand-made simulator reports (no chain needed).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { getAddress, keccak256, pad, toHex, zeroAddress, type Address, type Hex } from "viem";
import { parsePolicy, tokenToMicroUsd, weiToMicroUsd, MICRO, type PolicyFile } from "../src/policy.js";
import { evaluate, type RuleInput } from "../src/rules.js";
import { fmtUsd } from "../src/rules-core.js";
import { slotHex } from "../src/safe.js";
import type { SimOk } from "../src/simulate.js";

const A = (l: string): Address => getAddress(keccak256(toHex(l)).slice(0, 42));
const SAFE = A("safe"), GUARD = A("guard"), USDC = A("usdc"), WETH = A("weth"), MULTISEND = A("multisend");
const DESIGNER = A("designer"), PAYROLL = A("payroll"), ATTACKER = A("attacker");
const W = (n: bigint): Hex => pad(toHex(n), { size: 32 });

const policyFile: PolicyFile = {
  maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: 5, ethPriceUsd: 3000,
  tokens: [{ symbol: "mUSDC", address: USDC, decimals: 6, priceUsd: 1 }],
  allowedRecipients: [DESIGNER, PAYROLL], allowedDelegatecallTargets: [MULTISEND], allowedSpenders: [],
  approvalTtlSeconds: 300,
};
const policy = parsePolicy(policyFile);
const usdc = (n: bigint) => n * 10n ** 6n;
const cfg = { singleton: A("singleton"), ownerCount: 3n, threshold: 2n, nonce: 7n, guard: GUARD, fallbackHandler: A("fh") };

function sim(over: Partial<SimOk> = {}): SimOk {
  return {
    ok: true, safeTxHash: "0x01", forkBlock: 1n, forkWasReset: false, executed: true, revertReason: null,
    ethOut: [], ethIn: [], safeEthDelta: 0n, tokenTransfers: [], approvals: [],
    storageChanges: [
      { address: SAFE, slot: slotHex(5n), before: W(7n), after: W(8n), label: "nonce" },
      { address: GUARD, slot: "0xaa", before: W(123n), after: W(0n), label: "approvals[thisTx]" },
    ],
    codeChanges: [], configBefore: cfg, configAfter: { ...cfg, nonce: 8n }, owners: [], modules: [], unsupported: [],
    gasUsed: 1n, timingsMs: {}, ...over,
  };
}
const pay = (to: Address, amount: bigint, token = USDC) => ({ token, from: SAFE, to, value: amount, standard: "erc20" as const });
function input(over: Partial<RuleInput> = {}): RuleInput {
  return {
    safe: SAFE, guard: GUARD, realNonce: 7n, policy, ledger: { spent24hMicroUsd: 0n, txCountLastHour: 0 },
    tx: { to: USDC, value: 0n, data: "0x", operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 7n },
    sim: sim({ tokenTransfers: [pay(DESIGNER, usdc(8_000n))] }),
    ...over,
  };
}
const rules = (i: RuleInput) => evaluate(i).reasons.map((r) => r.rule).sort();

describe("policy", () => {
  test("valid file parses into integer micro-dollars", () => {
    assert.equal(policy.maxPerTxMicroUsd, 10_000n * MICRO);
    assert.equal(policy.tokens.get(USDC)?.priceMicroUsd, MICRO);
  });
  test("invalid files are refused", () => {
    assert.throws(() => parsePolicy({ ...policyFile, maxPerTxUsdc: 10.5 }), /whole dollars/);
    assert.throws(() => parsePolicy({ ...policyFile, extra: 1 }));
    assert.throws(() => parsePolicy({ ...policyFile, allowedRecipients: ["0x1234"] }));
    assert.throws(() => parsePolicy({ ...policyFile, allowedRecipients: [zeroAddress] }));
    assert.throws(() => parsePolicy({ ...policyFile, tokens: [policyFile.tokens[0]!, policyFile.tokens[0]!] }), /twice/);
    assert.throws(() => parsePolicy({ ...policyFile, approvalTtlSeconds: 99999 }));
  });
  test("conversions round UP and never use floats", () => {
    const t = policy.tokens.get(USDC)!;
    assert.equal(tokenToMicroUsd(1n, t), 1n);
    assert.equal(tokenToMicroUsd(usdc(8_000n), t), 8_000n * MICRO);
    assert.equal(weiToMicroUsd(1n, policy), 1n, "1 wei is worth > 0, so it rounds up to 1 micro-USD");
    assert.equal(weiToMicroUsd(10n ** 18n, policy), 3000n * MICRO);
    assert.equal(fmtUsd(8_000_500_000n), "$8,000.50");
  });
});

describe("rules", () => {
  test("normal payment → allow", () => {
    const d = evaluate(input());
    assert.equal(d.decision, "allow");
    assert.deepEqual(d.reasons, []);
    assert.equal(d.outflowMicroUsd, 8_000n * MICRO);
  });
  test("R0: gas refund fields, bad operation, wrong or unreadable nonce", () => {
    const base = input().tx;
    assert.deepEqual(rules(input({ tx: { ...base, gasPrice: 1n } })), ["R0"]);
    assert.deepEqual(rules(input({ tx: { ...base, refundReceiver: ATTACKER } })), ["R0"]);
    assert.ok(rules(input({ tx: { ...base, operation: 2 } })).includes("R0"));
    assert.deepEqual(rules(input({ realNonce: 8n })), ["R0"]);
    assert.deepEqual(rules(input({ realNonce: null })), ["R0"]);
  });
  test("R1: simulation unavailable / tx fails / unsupported / code change", () => {
    assert.deepEqual(rules(input({ sim: { ok: false, error: "timeout", timingsMs: {} } })), ["R1"]);
    assert.deepEqual(rules(input({ sim: sim({ executed: false, revertReason: "GS013" }) })), ["R1"]);
    assert.deepEqual(rules(input({ sim: sim({ unsupported: ["CALLCODE with value"] }) })), ["R1"]);
    assert.deepEqual(rules(input({ sim: sim({ codeChanges: [A("new")] }) })), ["R1"]);
  });
  test("R2: delegatecall only to allowlisted targets", () => {
    const base = input().tx;
    assert.deepEqual(rules(input({ tx: { ...base, to: A("evil"), operation: 1 } })), ["R2"]);
    assert.deepEqual(rules(input({ tx: { ...base, to: MULTISEND, operation: 1 } })), []);
  });
  test("R3–R5: any Safe storage change other than nonce+1 blocks, with the right rule", () => {
    const ch = (label: string | null, slot: Hex = "0x01") => sim({ storageChanges: [...sim().storageChanges, { address: SAFE, slot, before: W(1n), after: W(2n), label }] });
    assert.deepEqual(rules(input({ sim: ch("singleton") })), ["R3"]);
    assert.deepEqual(rules(input({ sim: ch("threshold") })), ["R4"]);
    assert.deepEqual(rules(input({ sim: ch(`owners[${ATTACKER}]`) })), ["R4"]);
    assert.deepEqual(rules(input({ sim: ch("guard") })), ["R5"]);
    assert.deepEqual(rules(input({ sim: ch(`modules[${ATTACKER}]`) })), ["R5"]);
    assert.deepEqual(rules(input({ sim: ch("fallbackHandler") })), ["R5"]);
    assert.deepEqual(rules(input({ sim: ch("signedMessages") })), ["R3"]);
    assert.deepEqual(rules(input({ sim: ch(null, "0xdead") })), ["R3"], "unknown slots block too");
    const d = evaluate(input({ sim: ch("singleton") }));
    assert.equal(d.configChanges.singleton, true);
    const weirdNonce = sim({ storageChanges: [{ address: SAFE, slot: slotHex(5n), before: W(7n), after: W(9n), label: "nonce" }] });
    assert.deepEqual(rules(input({ sim: weirdNonce })), ["R3"]);
  });
  test("R6: unknown recipient (tokens and ETH)", () => {
    assert.deepEqual(rules(input({ sim: sim({ tokenTransfers: [pay(ATTACKER, usdc(500n))] }) })), ["R6"]);
    const eth = sim({ ethOut: [{ from: SAFE, to: ATTACKER, value: 10n ** 15n, callType: "CALL" }] });
    assert.deepEqual(rules(input({ sim: eth })), ["R6"]);
  });
  test("R7: per-tx cap counts tokens + ETH; unpriced tokens and NFTs block", () => {
    assert.deepEqual(rules(input({ sim: sim({ tokenTransfers: [pay(DESIGNER, usdc(10_001n))] }) })), ["R7"]);
    assert.deepEqual(rules(input({ sim: sim({ tokenTransfers: [pay(DESIGNER, usdc(10_000n))] }) })), [], "exactly at the cap is allowed");
    const mixed = sim({ tokenTransfers: [pay(DESIGNER, usdc(8_000n))], ethOut: [{ from: SAFE, to: PAYROLL, value: 10n ** 18n, callType: "CALL" }] });
    assert.deepEqual(rules(input({ sim: mixed })), ["R7"], "8,000 USDC + 1 ETH ($3,000) = $11,000");
    assert.deepEqual(rules(input({ sim: sim({ tokenTransfers: [pay(DESIGNER, 1n, WETH)] }) })), ["R7"]);
    assert.deepEqual(rules(input({ sim: sim({ tokenTransfers: [{ ...pay(DESIGNER, 1n), standard: "erc721" }] }) })), ["R7"]);
  });
  test("R8 / R9: spending history", () => {
    assert.deepEqual(rules(input({ ledger: { spent24hMicroUsd: 45_000n * MICRO, txCountLastHour: 0 } })), ["R8"]);
    assert.deepEqual(rules(input({ ledger: { spent24hMicroUsd: 42_000n * MICRO, txCountLastHour: 0 } })), [], "42k + 8k = 50k: at the cap");
    assert.deepEqual(rules(input({ ledger: { spent24hMicroUsd: 0n, txCountLastHour: 5 } })), ["R9"]);
    assert.deepEqual(rules(input({ ledger: { spent24hMicroUsd: 0n, txCountLastHour: 4 } })), []);
    assert.deepEqual(rules(input({ ledger: null })), ["R8", "R9"]);
  });
  test("R10: approvals to unknown spenders block; revoking (0) is fine", () => {
    const appr = (value: bigint) => sim({ approvals: [{ kind: "approval", token: USDC, owner: SAFE, spender: ATTACKER, value }] });
    assert.deepEqual(rules(input({ sim: appr(usdc(1_000_000n)) })), ["R10"]);
    assert.deepEqual(rules(input({ sim: appr(0n) })), []);
    const all = (approved: boolean) => sim({ approvals: [{ kind: "approvalForAll", token: USDC, owner: SAFE, spender: ATTACKER, approved }] });
    assert.deepEqual(rules(input({ sim: all(true) })), ["R10", "R14"]); // all NFTs = unlimited (Step 40)
    assert.deepEqual(rules(input({ sim: all(false) })), []);
    const allowed = parsePolicy({ ...policyFile, allowedSpenders: [ATTACKER] });
    assert.deepEqual(rules(input({ policy: allowed, sim: appr(1n) })), []);
  });
  test("R14: unlimited approvals block even to an allowed spender; optional maxApprovalUsd", () => {
    const allowed = parsePolicy({ ...policyFile, allowedSpenders: [ATTACKER] });
    const go = (a: SimOk["approvals"][number], p = allowed) => rules(input({ policy: p, sim: sim({ approvals: [a] }) }));
    const erc20 = (value: bigint) => ({ kind: "approval" as const, standard: "erc20" as const, token: USDC, owner: SAFE, spender: ATTACKER, value });
    assert.deepEqual(go(erc20((1n << 256n) - 1n)), ["R14"]);
    assert.deepEqual(go(erc20(1n << 255n)), ["R14"]);
    assert.deepEqual(go(erc20(usdc(1_000_000n))), []);
    assert.deepEqual(go({ kind: "approval", token: USDC, owner: SAFE, spender: ATTACKER, value: (1n << 256n) - 1n }), ["R14"], "no standard = ERC-20");
    assert.deepEqual(go({ ...erc20((1n << 256n) - 1n), standard: "erc721" }), [], "one NFT id");
    assert.deepEqual(go({ kind: "approvalForAll", token: USDC, owner: SAFE, spender: ATTACKER, approved: true }), ["R14"]);
    const p2 = (value: bigint) => ({ kind: "permit2" as const, token: USDC, owner: SAFE, spender: ATTACKER, value });
    assert.deepEqual(go(p2((1n << 160n) - 1n)), ["R14"]);
    assert.deepEqual(go(p2(5_000_000n)), []);
    assert.deepEqual(go(p2(5_000_000n), policy), ["R10"], "Permit2 to a spender that is not allowed");
    const capped = parsePolicy({ ...policyFile, allowedSpenders: [ATTACKER], maxApprovalUsd: 10_000 });
    assert.deepEqual(go(erc20(usdc(10_000n)), capped), []);
    assert.deepEqual(go(erc20(usdc(10_001n)), capped), ["R14"]);
    assert.deepEqual(go({ ...erc20(1n), token: WETH }, capped), ["R14"], "unpriced token with a cap");
    assert.deepEqual(go(erc20(0n), capped), []);
  });
  test("R11: tx to the guard, or guard storage changes beyond this tx's approval", () => {
    assert.ok(rules(input({ tx: { ...input().tx, to: GUARD } })).includes("R11"));
    const timer = sim({ storageChanges: [...sim().storageChanges, { address: GUARD, slot: slotHex(1n), before: W(0n), after: W(999n), label: "removalReadyAt" }] });
    assert.deepEqual(rules(input({ sim: timer })), ["R11"]);
    const otherApproval = sim({ storageChanges: [...sim().storageChanges, { address: GUARD, slot: "0xbb", before: W(0n), after: W(5n), label: null }] });
    assert.deepEqual(rules(input({ sim: otherApproval })), ["R11"]);
  });
  test("all failing reasons are reported together", () => {
    const d = evaluate(input({
      realNonce: 8n,
      sim: sim({ tokenTransfers: [pay(ATTACKER, usdc(60_000n))] }),
      ledger: { spent24hMicroUsd: 0n, txCountLastHour: 9 },
    }));
    assert.deepEqual(d.reasons.map((r) => r.rule).sort(), ["R0", "R6", "R7", "R8", "R9"]);
    assert.equal(d.decision, "block");
  });
  test("malformed input never throws; it blocks", () => {
    const d = evaluate({ ...input(), tx: { ...input().tx, to: "not-an-address" as Address } });
    assert.equal(d.decision, "block");
    assert.equal(d.reasons[0]?.rule, "R1");
  });
});
