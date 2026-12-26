// Step 41 acceptance: R13 payment intents, black-box over HTTP, outcome checked on-chain.
// Runs a Gorget server whose policy has requireIntent: true. Rust server only (R13 is not in the TS reference).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Address, type Hex } from "viem";
import { startNet, erc20Abi, MULTISEND_CALL_ONLY, type Net } from "./lib/localnet.js";
import { type SafeTx } from "./lib/owners.js";
import { startServer, post, type Server } from "./lib/server.js";
import { serverEnv } from "./lib/config.js";
import { USDC, pay, msEntry, multiSend } from "./lib/scenarios.js";

const skip = process.env.GORGET_SERVER === "ts" ? "R13 exists only in the Rust backend" : false;
const DATA = join(dirname(fileURLToPath(import.meta.url)), "data-intent");
const PORT = 8790;
const TOKEN = "acceptance-intent-token-not-a-secret-0123456789"; // local test value only
let net: Net, server: Server, env: Record<string, string>;

before(async () => {
  if (skip) return;
  if (existsSync(DATA)) rmSync(DATA, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  net = await startNet();
  env = serverEnv(net, DATA);
  const policy = JSON.parse(readFileSync(env.POLICY_FILE!, "utf8"));
  writeFileSync(env.POLICY_FILE!, JSON.stringify({ ...policy, requireIntent: true }, null, 2));
  env = { ...env, INTENT_API_TOKEN: TOKEN, INTENTS_FILE: join(DATA, "intents.json") };
  server = await startServer(env, PORT);
}, { timeout: 300_000 });

after(async () => {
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
type CheckBody = { decision: "allow" | "block"; reasons: { rule: string; message: string }[]; approvalTx: Hex | null; intent: string | null };
async function check(tx: SafeTx): Promise<CheckBody> {
  const r = await post(server.url, "/check", body(tx));
  if (r.unreachable) throw new Error("unreachable");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as CheckBody;
}
const rulesOf = (c: CheckBody) => [...new Set(c.reasons.map((r) => r.rule))].sort();
const txOf = (to: Address, data: Hex, op: 0 | 1 = 0) => net.owners.txOf(to, data, op, 0n);
const fresh = () => net.timeJump(25 * 3600);
const bal = (a: Address) => net.real.readContract({ address: net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });
async function call(path: string, init: { method?: string; auth?: string | null; json?: unknown; csv?: string }) {
  const headers: Record<string, string> = {};
  if (init.auth !== null) headers.authorization = `Bearer ${init.auth ?? TOKEN}`;
  if (init.json !== undefined) headers["content-type"] = "application/json";
  if (init.csv !== undefined) headers["content-type"] = "text/csv";
  const r = await fetch(server.url + path, { method: init.method ?? "POST", headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.csv, signal: AbortSignal.timeout(20_000) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const intent = (reference: string, transfers: { to: Address; usdc: bigint }[]) =>
  call("/intent", { json: { safe: net.safe, reference, transfers: transfers.map((t) => ({ token: net.usdc, to: t.to, amount: USDC(t.usdc).toString() })) } });

describe("R13 payment intents (Step 41)", { skip }, () => {
  test("endpoints need the bearer token", async () => {
    assert.equal((await call("/intents", { method: "GET", auth: null })).status, 401);
    assert.equal((await call("/intents", { method: "GET", auth: "wrong-token-of-some-length-000" })).status, 401);
    assert.equal((await call("/intent", { auth: null, json: {} })).status, 401);
    assert.equal((await call("/intents", { method: "GET" })).status, 200);
  });

  test("a CSV with one bad line is refused whole", async () => {
    const csv = `token,to,amount\n${net.usdc},${net.who.designer},${USDC(10n)}\n${net.usdc},${net.who.payroll},abc\n`;
    const r = await call(`/intent/csv?safe=${net.safe}&reference=bad`, { csv });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /line 3/);
    const list = await call("/intents", { method: "GET" });
    assert.equal(list.body.intents.length, 0, "nothing stored");
  });

  test("no intent → R13 block, and the owners can't execute it anyway", async () => {
    await fresh();
    const tx = await txOf(net.usdc, pay(net.who.designer, USDC(8_000n)));
    const c = await check(tx);
    assert.equal(c.decision, "block");
    assert.deepEqual(rulesOf(c), ["R13"], JSON.stringify(c.reasons));
    const x = await net.owners.execute(tx);
    assert.equal(x.reason, "NotApproved");
  });

  test("matching intent → allow and execute; the intent is used once", async () => {
    await fresh();
    const r = await intent("invoice 42", [{ to: net.who.designer, usdc: 8_000n }]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const tx = await txOf(net.usdc, pay(net.who.designer, USDC(8_000n)));
    const c = await check(tx);
    assert.equal(c.decision, "allow", JSON.stringify(c.reasons));
    assert.equal(c.intent, r.body.id);
    const before = await bal(net.who.designer);
    assert.equal((await net.owners.execute(tx)).status, "success");
    assert.equal(await bal(net.who.designer), before + USDC(8_000n));
    const list = await call("/intents", { method: "GET" });
    assert.equal(list.body.intents.find((i: any) => i.id === r.body.id).status, "used");
    // the same payment again (next nonce): the intent is used up
    const again = await check(await txOf(net.usdc, pay(net.who.designer, USDC(8_000n))));
    assert.deepEqual(rulesOf(again), ["R13"]);
  });

  test("a tampered amount is blocked and leaves the intent open", async () => {
    await fresh();
    const r = await intent("invoice 43", [{ to: net.who.designer, usdc: 5_000n }]);
    const c = await check(await txOf(net.usdc, pay(net.who.designer, USDC(5_001n))));
    assert.deepEqual(rulesOf(c), ["R13"]);
    assert.match(c.reasons[0]!.message, /invoice 43/);
    const list = await call("/intents", { method: "GET" });
    assert.equal(list.body.intents.find((i: any) => i.id === r.body.id).status, "open");
  });

  test("a CSV intent for a two-payee batch: exact batch executes, a batch with an extra payee is blocked", async () => {
    await fresh();
    const csv = `token,to,amount\n${net.usdc},${net.who.designer},${USDC(1_000n)}\n${net.usdc},${net.who.payroll},${USDC(2_000n)}\n`;
    const r = await call(`/intent/csv?safe=${net.safe}&reference=payroll%20Dec&expiresInSeconds=3600`, { csv });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const extra = multiSend([msEntry(net.usdc, 0n, pay(net.who.designer, USDC(1_000n))), msEntry(net.usdc, 0n, pay(net.who.payroll, USDC(2_000n))), msEntry(net.usdc, 0n, pay(net.who.payroll, USDC(1n)))]);
    const blocked = await check(await txOf(MULTISEND_CALL_ONLY, extra, 1));
    assert.deepEqual(rulesOf(blocked), ["R13"]);
    assert.match(blocked.reasons[0]!.message, /not expected/);
    const exact = multiSend([msEntry(net.usdc, 0n, pay(net.who.payroll, USDC(2_000n))), msEntry(net.usdc, 0n, pay(net.who.designer, USDC(1_000n)))]);
    const tx = await txOf(MULTISEND_CALL_ONLY, exact, 1);
    const c = await check(tx);
    assert.equal(c.decision, "allow", JSON.stringify(c.reasons));
    assert.equal((await net.owners.execute(tx)).status, "success");
  });

  test("used intents survive a restart", async () => {
    await server.stop();
    server = await startServer(env, PORT);
    const list = await call("/intents", { method: "GET" });
    assert.ok(list.body.intents.filter((i: any) => i.status === "used").length >= 2);
    assert.ok(list.body.intents.some((i: any) => i.reference === "invoice 43" && i.status === "open"));
  });

  test("without INTENT_API_TOKEN the endpoints are off (and requireIntent refuses to start)", async () => {
    await server.stop();
    const { INTENT_API_TOKEN: _t, ...noToken } = env;
    const policy = JSON.parse(readFileSync(env.POLICY_FILE!, "utf8"));
    await assert.rejects(startServer(noToken, PORT, { waitMs: 30_000 }), /INTENT_API_TOKEN/);
    writeFileSync(env.POLICY_FILE!, JSON.stringify({ ...policy, requireIntent: false }, null, 2));
    server = await startServer(noToken, PORT);
    assert.equal((await call("/intent", { json: {} })).status, 503);
    assert.equal((await call("/intents", { method: "GET" })).status, 503);
  });
});
