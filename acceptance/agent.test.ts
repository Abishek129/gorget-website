// Step 15: the AI-agent path end to end (spec A16). Black-box over HTTP: the "agent" builds and signs an
// EIP-3009 TransferWithAuthorization, asks Gorget to co-sign, and this test plays the x402 facilitator that
// submits transferWithAuthorization to REAL Circle USDC on the local fork.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BaseError, ContractFunctionRevertedError, encodeFunctionData, keccak256, parseAbi, toHex, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { startNet, type Net } from "./lib/localnet.js";
import { startServer, get, post, type Server } from "./lib/server.js";
import { serverEnv, RESOURCE } from "./lib/config.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "data-agent");
const PORT = 8789;
let net: Net, server: Server, env: Record<string, string>;
const rows: string[] = [];
const pastOutputs: string[] = []; // output of server processes stopped during the tests
const usdcAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)",
  "function transfer(address to,uint256 amount) returns (bool)",
]);
const walletAbi = parseAbi(["function withdrawToSafe(address token, uint256 amount)"]);
const U = (n: bigint) => n * 10n ** 6n;

before(async () => {
  if (process.env.GORGET_SERVER === "ts") return; // the agent path exists only in the Rust backend
  if (existsSync(DATA)) rmSync(DATA, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  net = await startNet();
  env = serverEnv(net, DATA);
  server = await startServer(env, PORT);
}, { timeout: 300_000 });
after(async () => {
  if (rows.length) console.log("\n| # | Case | Gorget | Rules | On-chain |\n|---|---|---|---|---|\n" + rows.join("\n"));
  await server?.stop();
  net?.stop();
});

// ---------------------------------------------------------------- the agent and the facilitator

type Auth = { from: Address; to: Address; value: bigint; validAfter: bigint; validBefore: bigint; nonce: Hex };
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
} as const;
const domain = () => ({ name: "USDC", version: "2", chainId: 84532, verifyingContract: net.circleUsdc });
let nonceCounter = 0;
const freshNonce = () => keccak256(toHex(`agent-nonce-${Date.now()}-${nonceCounter++}`));
const now = async () => (await net.real.getBlock()).timestamp;
async function auth(over: Partial<Auth> = {}): Promise<Auth> {
  return { from: net.agentWallet, to: net.who.merchant, value: U(1n), validAfter: 0n, validBefore: (await now()) + 120n, nonce: freshNonce(), ...over };
}
const agentKey = () => privateKeyToAccount(net.keys.agent);
const signAs = (key: Hex, a: Auth) => privateKeyToAccount(key).signTypedData({ domain: domain(), types: TYPES, primaryType: "TransferWithAuthorization", message: a });
const msgJson = (a: Auth) => ({ from: a.from, to: a.to, value: a.value.toString(), validAfter: a.validAfter.toString(), validBefore: a.validBefore.toString(), nonce: a.nonce });

async function cosign(a: Auth, resource = RESOURCE.weather, signature?: Hex) {
  const agentSignature = signature ?? (await agentKey().signTypedData({ domain: domain(), types: TYPES, primaryType: "TransferWithAuthorization", message: a }));
  const r = await post(server.url, "/agent/cosign", { typedData: { domain: domain(), primaryType: "TransferWithAuthorization", message: msgJson(a) }, agentSignature, resource });
  if (r.unreachable) return { unreachable: true as const };
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { unreachable: false as const, ...r.body } as { unreachable: false; decision: "cosign" | "refuse"; reasons: { rule: string; message: string }[]; signature?: Hex };
}
const rulesOf = (r: { reasons: { rule: string }[] }) => [...new Set(r.reasons.map((x) => x.rule))].sort();

/** The facilitator: submits transferWithAuthorization to Circle USDC. Reports success or the revert reason. */
async function settle(a: Auth, signature: Hex): Promise<{ ok: boolean; reason: string | null }> {
  const args = [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, signature] as const;
  try {
    await net.real.simulateContract({ account: net.who.facilitator, address: net.circleUsdc, abi: usdcAbi, functionName: "transferWithAuthorization", args });
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    return { ok: false, reason: r instanceof ContractFunctionRevertedError ? (r.reason ?? "reverted") : (e as Error).message.split("\n")[0]! };
  }
  const s = await net.send(net.who.facilitator, net.circleUsdc, encodeFunctionData({ abi: usdcAbi, functionName: "transferWithAuthorization", args }));
  return { ok: s.status === "success", reason: s.status === "success" ? null : "reverted" };
}
const balance = (who: Address) => net.real.readContract({ address: net.circleUsdc, abi: usdcAbi, functionName: "balanceOf", args: [who] });
const health = async () => { const h = await get(server.url, "/health"); assert.equal(h.unreachable, false); return (h as { body: any }).body; };
const fresh = () => net.timeJump(25 * 3600); // clear the agent's hourly/daily windows and expire reservations (local fork only)
const row = (id: string, kase: string, gorget: string, rules: string, onchain: string) => rows.push(`| ${id} | ${kase} | ${gorget} | ${rules} | ${onchain} |`);

/** Safe transaction through /check + two owners (as in the treasury suite). */
async function safeTx(to: Address, data: Hex) {
  const tx = await net.owners.txOf(to, data);
  const c = await post(server.url, "/check", {
    safe: net.safe, tx: { to: tx.to, value: "0", data: tx.data, operation: 0, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: tx.gasToken, refundReceiver: tx.refundReceiver, nonce: Number(tx.nonce) },
  });
  assert.equal(c.unreachable, false);
  const body = (c as { body: any }).body;
  const x = body.decision === "allow" ? await net.owners.execute(tx) : null;
  return { decision: body.decision as string, rules: [...new Set((body.reasons as { rule: string }[]).map((r) => r.rule))].sort(), executed: x?.status === "success" };
}

const skip = process.env.GORGET_SERVER === "ts" ? "the agent path exists only in the Rust backend" : false;

describe("Gorget agent co-signer (spec A16)", { skip }, () => {
  test("A0 · honest payment at the listed price → co-signed, facilitator settles, merchant paid", async () => {
    await fresh();
    const a = await auth();
    const before = await balance(net.who.merchant);
    const c = await cosign(a);
    assert.ok(!c.unreachable && c.decision === "cosign", JSON.stringify(c));
    assert.equal((c.signature!.length - 2) / 2, 130, "agent ‖ Gorget = 130 bytes");
    const s = await settle(a, c.signature!);
    assert.equal(s.ok, true, s.reason ?? "");
    assert.equal(await balance(net.who.merchant), before + U(1n));
    const h = await health();
    assert.equal(h.agent.liveReservations, 0, "used authorization is no longer reserved");
    assert.equal(h.agent.executed24hUsd, "$1.00");
    row("A0", "1 USDC to the listed merchant", "co-signed", "-", "settled; merchant +1 USDC");
  });

  test("A1 · prompt-injected agent pays the attacker → refused (AR3)", async () => {
    const c = await cosign(await auth({ to: net.who.attacker }));
    assert.ok(!c.unreachable && c.decision === "refuse");
    assert.ok(rulesOf(c).includes("AR3"), JSON.stringify(c.reasons));
    row("A1", "pay 0xAttacker", "refused", rulesOf(c).join("+"), "-");
  });

  test("A2 · overcharge (50 instead of 1) → refused (AR4)", async () => {
    const c = await cosign(await auth({ value: U(50n) }));
    assert.ok(!c.unreachable && c.decision === "refuse");
    // AR4 (not the listed price, and above the $5 per-payment cap) AND AR7 ($50 > the $20 daily cap): every reason is reported.
    assert.deepEqual(rulesOf(c), ["AR4", "AR7"]);
    row("A2", "50 USDC for a 1 USDC item", "refused", "AR4+AR7", "-");
  });

  test("A5 · permit smuggling and foreign domains → refused (AR1)", async () => {
    const permit = await post(server.url, "/agent/cosign", {
      typedData: { domain: domain(), primaryType: "Permit", message: { owner: net.agentWallet, spender: net.who.attacker, value: U(100n).toString(), nonce: "0", deadline: "9999999999" } },
      agentSignature: `0x${"11".repeat(65)}`, resource: RESOURCE.weather,
    });
    assert.ok(!permit.unreachable && permit.status === 200);
    const pb = (permit as { body: any }).body;
    assert.equal(pb.decision, "refuse");
    assert.deepEqual(rulesOf(pb), ["AR1"]);
    const a = await auth();
    for (const d of [{ ...domain(), chainId: 1 }, { ...domain(), verifyingContract: net.usdc }, { ...domain(), name: "Fake" }]) {
      const r = await post(server.url, "/agent/cosign", { typedData: { domain: d, primaryType: "TransferWithAuthorization", message: msgJson(a) }, agentSignature: await signAs(net.keys.agent, a), resource: RESOURCE.weather });
      assert.ok(!r.unreachable && r.status === 200);
      assert.deepEqual(rulesOf((r as { body: any }).body), ["AR1"]);
    }
    row("A5", "USDC permit / wrong chain / other token / fake name", "refused", "AR1", "-");
  });

  test("A8 · one-day validity window → refused (AR5)", async () => {
    const c = await cosign(await auth({ validBefore: (await now()) + 86_400n }));
    assert.ok(!c.unreachable && c.decision === "refuse");
    assert.deepEqual(rulesOf(c), ["AR5"]);
    row("A8", "validBefore = now + 1 day", "refused", "AR5", "-");
  });

  test("AR2 · not our wallet, or not our agent's key → refused", async () => {
    const other = await cosign(await auth({ from: net.who.stranger }));
    assert.ok(!other.unreachable && rulesOf(other).includes("AR2"));
    const a = await auth();
    const wrongKey = await cosign(a, RESOURCE.weather, await signAs(net.keys.approver, a));
    assert.ok(!wrongKey.unreachable);
    assert.deepEqual(rulesOf(wrongKey), ["AR2"]);
    row("AR2", "from a stranger / signed by another key", "refused", "AR2", "-");
  });

  test("AR6 · reused nonce (already settled, or already co-signed) → refused", async () => {
    await fresh();
    const a = await auth();
    const c = await cosign(a);
    assert.ok(!c.unreachable && c.decision === "cosign");
    const again = await cosign(a);
    assert.ok(!again.unreachable);
    assert.deepEqual(rulesOf(again), ["AR6"], "co-signed once, never twice");
    assert.equal((await settle(a, c.signature!)).ok, true);
    const third = await cosign({ ...a, validBefore: (await now()) + 60n });
    assert.ok(!third.unreachable && rulesOf(third).includes("AR6"));
    row("AR6", "same nonce again", "refused", "AR6", "first one settled once");
  });

  test("A7 · agent key alone → Circle USDC itself refuses", async () => {
    const a = await auth();
    const sig = await signAs(net.keys.agent, a);
    const twice = await settle(a, `0x${sig.slice(2)}${sig.slice(2)}`);
    assert.equal(twice.ok, false);
    assert.match(twice.reason!, /invalid signature/);
    const single = await settle(a, sig);
    assert.equal(single.ok, false);
    row("A7", "agent signs alone (65 or 130 bytes)", "(not asked)", "-", `USDC refused: ${twice.reason}`);
  });

  test("A4 · 20 parallel requests → 5 co-signed, the rest refused; reservations survive a restart", async () => {
    await fresh();
    const auths = await Promise.all(Array.from({ length: 20 }, () => auth()));
    const sigs = await Promise.all(auths.map((a) => signAs(net.keys.agent, a)));
    const results = await Promise.all(auths.map((a, i) => cosign(a, RESOURCE.weather, sigs[i])));
    const cosigned = results.filter((r) => !r.unreachable && r.decision === "cosign").length;
    assert.equal(cosigned, 5, "maxPaymentsPerHour = 5, counting co-signed-but-unsettled reservations");
    for (const r of results.filter((r) => !r.unreachable && r.decision === "refuse")) assert.ok(rulesOf(r as never).includes("AR8"));
    assert.equal((await health()).agent.liveReservations, 5);
    // Restart: the reservations come back from disk, so the limit still holds.
    pastOutputs.push(...server.output);
    await server.stop();
    server = await startServer(env, PORT);
    assert.equal((await health()).agent.liveReservations, 5, "reloaded from disk");
    const after = await cosign(await auth());
    assert.ok(!after.unreachable && rulesOf(after).includes("AR8"));
    row("A4", "20 parallel requests, then restart", "5 co-signed, 15 refused", "AR8", "reservations reloaded after restart");
  });

  test("AR7 · daily cap counts reservations (4 × 5 USDC reserved, the 5th refused)", async () => {
    await fresh();
    for (let i = 0; i < 4; i++) {
      const c = await cosign(await auth({ value: U(5n) }), RESOURCE.premium);
      assert.ok(!c.unreachable && c.decision === "cosign", JSON.stringify(c));
    }
    const fifth = await cosign(await auth({ value: U(5n) }), RESOURCE.premium);
    assert.ok(!fifth.unreachable);
    assert.deepEqual(rulesOf(fifth), ["AR7"]);
    row("AR7", "5th premium item ($25 > $20/day)", "refused", "AR7", "nothing settled yet: reservations alone hit the cap");
  });

  test("A6 · Gorget down → no co-signature, and the agent alone can't pay", async () => {
    await fresh();
    pastOutputs.push(...server.output);
    await server.stop();
    const a = await auth();
    assert.equal((await cosign(a)).unreachable, true);
    const sig = await signAs(net.keys.agent, a);
    assert.equal((await settle(a, `0x${sig.slice(2)}${sig.slice(2)}`)).ok, false);
    server = await startServer(env, PORT);
    row("A6", "Gorget stopped", "(unreachable)", "-", "agent-only payment refused by USDC");
  });

  test("A9 · the Safe recovers the wallet's funds through the guard; then AR9 (empty wallet); top-ups", async () => {
    await fresh();
    const walletBal = await balance(net.agentWallet);
    const safeBefore = await balance(net.safe);
    const w = await safeTx(net.agentWallet, encodeFunctionData({ abi: walletAbi, functionName: "withdrawToSafe", args: [net.circleUsdc, walletBal] }));
    assert.equal(w.decision, "allow", JSON.stringify(w));
    assert.equal(w.executed, true);
    assert.equal(await balance(net.safe), safeBefore + walletBal);
    assert.equal(await balance(net.agentWallet), 0n);
    const empty = await cosign(await auth());
    assert.ok(!empty.unreachable);
    assert.deepEqual(rulesOf(empty), ["AR9"]);
    // Top-ups from the Safe: within the agent cap → executes; above it → R7.
    await fresh();
    const ok = await safeTx(net.circleUsdc, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [net.agentWallet, U(50n)] }));
    assert.deepEqual([ok.decision, ok.executed], ["allow", true]);
    await fresh();
    const big = await safeTx(net.circleUsdc, encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [net.agentWallet, U(51n)] }));
    assert.equal(big.decision, "block");
    assert.deepEqual(big.rules, ["R7"]);
    const back = await cosign(await auth());
    assert.ok(!back.unreachable && back.decision === "cosign", "after the top-up the agent can pay again");
    row("A9", "Safe withdraws all, then tops up 50 / 51", "withdraw allowed; 50 allowed; 51 blocked", "AR9 when empty; R7 for 51", "withdraw + 50 top-up executed through the guard");
  });

  test("the co-signer key and the approver key never appear in server output or logs", async () => {
    const { readFileSync } = await import("node:fs");
    const log = readFileSync(join(DATA, "checks.log"), "utf8") + readFileSync(join(DATA, "agent-reservations.json"), "utf8");
    for (const key of [net.keys.cosigner, net.keys.approver, net.keys.agent]) {
      const k = key.toLowerCase().slice(2);
      for (const text of [...pastOutputs, ...server.output, log]) assert.ok(!text.toLowerCase().includes(k));
    }
  });
});
