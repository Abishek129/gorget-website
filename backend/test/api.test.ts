// Step 9: the whole service on two local chains. Approvals are written on the "real" chain and the
// owners then execute (or fail to execute) there.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { encodeFunctionData, parseAbi, parseEther, type Address, type Hex } from "viem";
import { startLocalnet, erc20Abi, type Localnet } from "./helpers/localnet.js";
import { Gorget, type CheckResponse } from "../src/check.js";
import { guardAbi } from "../src/approve.js";
import { buildServer } from "../src/server.js";
import type { Config } from "../src/config.js";
import { parsePolicy, type Policy } from "../src/policy.js";
import { readSafeConfig, MULTISEND_CALL_ONLY, type SafeTx } from "../src/safe.js";

const LOG = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "data", "test-api-checks.log");
let net: Localnet, g: Gorget, app: FastifyInstance, cfg: Config, policy: Policy;
const bodies: string[] = [];
const USDC = (n: bigint) => n * 10n ** 6n;

before(async () => {
  if (existsSync(LOG)) rmSync(LOG);
  net = await startLocalnet();
  policy = parsePolicy({
    maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: 5, ethPriceUsd: 3000,
    tokens: [{ symbol: "mUSDC", address: net.usdc, decimals: 6, priceUsd: 1 }],
    allowedRecipients: [net.accounts.designer, net.accounts.payroll],
    allowedDelegatecallTargets: [MULTISEND_CALL_ONLY], allowedSpenders: [], approvalTtlSeconds: 300,
  });
  cfg = {
    realRpcUrl: net.realUrl, simRpcUrl: net.simUrl, safe: net.safe, guard: net.guard, approverKey: net.approverKey,
    policyFile: "(in test)", ledgerStartBlock: net.safeDeployBlock, checkLog: LOG, host: "127.0.0.1", port: 0,
  };
  g = new Gorget(cfg, policy);
  await g.init({ watchIntervalMs: 0 });
  app = buildServer(g);
}, { timeout: 300_000 });
after(async () => { g?.close(); await app?.close(); net?.stop(); });

const json = (tx: SafeTx, safe: Address = net.safe) => ({
  safe, tx: {
    to: tx.to, value: tx.value.toString(), data: tx.data, operation: tx.operation, safeTxGas: tx.safeTxGas.toString(),
    baseGas: tx.baseGas.toString(), gasPrice: tx.gasPrice.toString(), gasToken: tx.gasToken, refundReceiver: tx.refundReceiver,
    nonce: Number(tx.nonce),
  },
});
async function post(payload: unknown, raw?: string) {
  const r = await app.inject({ method: "POST", url: "/check", payload: raw ?? (payload as object), headers: { "content-type": "application/json" } });
  bodies.push(r.body);
  return { code: r.statusCode, body: r.json() as CheckResponse & { error?: string } };
}
async function get(url: string) {
  const r = await app.inject({ method: "GET", url });
  bodies.push(r.body);
  return { code: r.statusCode, body: r.json() as Record<string, unknown> };
}
const pay = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
const bal = (a: Address) => net.chains.real.readContract({ address: net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const approvalOf = (h: Hex) => net.chains.real.readContract({ address: net.guard, abi: guardAbi, functionName: "approvals", args: [h] });
const nonce = async () => (await readSafeConfig(net.chains.real, net.safe)).nonce;
const approverTxCount = () => net.chains.real.getTransactionCount({ address: g.approver.address });

describe("Gorget service", () => {
  test("allowed payment → approval on-chain → owners execute → ledger records it", async () => {
    const before = (await get("/ledger")).body as { txCountLastHour: number; spent24hUsd: string };
    const tx = await net.txOf(net.usdc, pay(net.accounts.designer, USDC(8_000n)));
    const { code, body } = await post(json(tx));
    assert.equal(code, 200);
    assert.equal(body.decision, "allow", JSON.stringify(body.reasons));
    assert.ok(body.approvalTx);
    const onchainHash = await net.chains.real.readContract({
      address: net.safe, abi: parseAbi(["function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)"]),
      functionName: "getTransactionHash", args: [tx.to, tx.value, tx.data, tx.operation, 0n, 0n, 0n, tx.gasToken, tx.refundReceiver, tx.nonce],
    });
    assert.equal(body.safeTxHash, onchainHash, "Gorget's safeTxHash = the Safe's own");
    assert.equal(await approvalOf(body.safeTxHash), BigInt(body.expiresAt!), "approval stored with the returned expiry");
    assert.equal(body.simulation.outflowUsd, "$8,000.00");
    for (const k of ["decode", "simulate", "rules", "decision", "total"] as const) assert.equal(typeof body.latencyMs[k], "number");
    assert.equal(typeof body.latencyMs.approvalConfirmed, "number");

    const designerBefore = await bal(net.accounts.designer);
    const r = await net.ownersExecute(tx);
    assert.equal(r.status, "success", "the guard accepts Gorget's approval");
    assert.equal(await bal(net.accounts.designer), designerBefore + USDC(8_000n));
    assert.equal(await approvalOf(body.safeTxHash), 0n, "approval used up");

    const afterL = (await get("/ledger")).body as { txCountLastHour: number; spent24hUsd: string; executions: { txHash: string; outflowUsd: string }[] };
    assert.equal(afterL.txCountLastHour, before.txCountLastHour + 1);
    assert.equal(afterL.executions.find((e) => e.txHash === r.txHash)?.outflowUsd, "$8,000.00");
  });

  test("blocked payment → no approval written → executing anyway reverts NotApproved", async () => {
    const tx = await net.txOf(net.usdc, pay(net.accounts.attacker, USDC(500n)));
    const approverNonce = await approverTxCount();
    const { body } = await post(json(tx));
    assert.equal(body.decision, "block");
    assert.deepEqual(body.reasons.map((r) => r.rule), ["R6"]);
    assert.equal(body.approvalTx, null);
    assert.equal(await approverTxCount(), approverNonce, "approver sent nothing");
    const n = await nonce();
    const r = await net.ownersExecute(tx);
    assert.equal(r.status, "reverted");
    assert.equal(r.reason, "NotApproved");
    assert.equal(await nonce(), n, "nothing executed");
  });

  test("an approval is single-use: same payment at the next nonce needs a new check", async () => {
    const tx = await net.txOf(net.usdc, pay(net.accounts.payroll, USDC(100n)));
    assert.equal((await post(json(tx))).body.decision, "allow");
    assert.equal((await post(json(tx))).body.decision, "allow", "checking the same tx twice is fine");
    assert.equal((await net.ownersExecute(tx)).status, "success");
    const next = await net.txOf(net.usdc, pay(net.accounts.payroll, USDC(100n)));
    const r = await net.ownersExecute(next);
    assert.equal(r.reason, "NotApproved");
    const stale = await post(json(tx));
    assert.equal(stale.body.decision, "block");
    assert.ok(stale.body.reasons.some((x) => x.rule === "R0"), "old nonce is refused");
  });

  test("ETH payment is counted in the ledger from the real tx's trace", async () => {
    const tx = await net.txOf(net.accounts.designer, "0x", 0, parseEther("1"));
    const { body } = await post(json(tx));
    assert.equal(body.decision, "allow", JSON.stringify(body.reasons));
    const r = await net.ownersExecute(tx);
    assert.equal(r.status, "success");
    const l = (await get("/ledger")).body as { executions: { txHash: string; outflowUsd: string }[] };
    assert.equal(l.executions.find((e) => e.txHash === r.txHash)?.outflowUsd, "$3,000.00");
  });

  test("restart: a fresh instance rebuilds the same spending history from the chain", async () => {
    await g.ledger.sync();
    const g2 = new Gorget(cfg, policy);
    await g2.init({ watchIntervalMs: 0 });
    assert.deepEqual(g2.ledger.summary(), g.ledger.summary());
    assert.deepEqual(g2.ledger.recent(), g.ledger.recent());
    g2.close();
  });

  test("invalid input → 400, nothing written", async () => {
    const approverNonce = await approverTxCount();
    const tx = await net.txOf(net.usdc, pay(net.accounts.designer, 1n));
    assert.equal((await post(null, "{not json")).code, 400);
    const missing = json(tx) as { tx: Record<string, unknown> };
    delete missing.tx.nonce;
    const m = await post(missing);
    assert.equal(m.code, 400);
    assert.match(m.body.error!, /nonce/);
    assert.equal((await post({ ...json(tx), extra: 1 })).code, 400);
    assert.equal((await post({ ...json(tx), tx: { ...json(tx).tx, value: "-1" } })).code, 400);
    assert.equal((await post({ ...json(tx), tx: { ...json(tx).tx, data: "0xabc" } })).code, 400);
    const other = await post(json(tx, net.accounts.attacker));
    assert.equal(other.code, 400);
    assert.match(other.body.error!, /protects/);
    assert.equal(await approverTxCount(), approverNonce);
  });

  test("simulator down → refuses to start; and a check without it is BLOCKED with nothing written", async () => {
    const down = { ...cfg, simRpcUrl: "http://127.0.0.1:8699" };
    await assert.rejects(new Gorget(down, policy).init({ watchIntervalMs: 0 }));
    const g3 = new Gorget(down, policy);
    const approverNonce = await approverTxCount();
    const r = await g3.check(json(await net.txOf(net.usdc, pay(net.accounts.designer, USDC(10n)))));
    assert.equal(r.decision, "block");
    assert.ok(r.reasons.some((x) => x.rule === "R1" && /simulation unavailable/.test(x.message)));
    assert.equal(r.approvalTx, null);
    assert.equal(await approverTxCount(), approverNonce);
  });

  test("wrong approver key → refuses to start", async () => {
    const wrongKey = `0x${"11".repeat(32)}` as Hex;
    await assert.rejects(new Gorget({ ...cfg, approverKey: wrongKey }, policy).init({ watchIntervalMs: 0 }), /not the guard's approver/);
  });

  test("/health and /ledger", async () => {
    const h = (await get("/health")).body;
    assert.equal(h.status, "ok");
    assert.equal(h.guardAttached, true);
    assert.equal(h.approver, g.approver.address);
    assert.equal(h.removalScheduled, null);
    const l = (await get("/ledger")).body;
    assert.equal(l.dailyCapUsd, "$50,000.00");
    assert.equal(typeof l.txCountLastHour, "number");
  });

  test("guard removal scheduled → loud alert and shown in /health (A3.3)", async () => {
    const sched = encodeFunctionData({ abi: parseAbi(["function scheduleRemoval()"]), functionName: "scheduleRemoval" });
    const r = await net.ownersExecute(await net.txOf(net.guard, sched));
    assert.equal(r.status, "success", "exception A: no Gorget approval needed");
    await g.watchRemovals();
    assert.equal(g.removalAlerts.length, 1);
    const h = (await get("/health")).body as { removalScheduled: { readyAt: string } | null };
    assert.ok(h.removalScheduled && BigInt(h.removalScheduled.readyAt) > 0n);
    const cancel = encodeFunctionData({ abi: parseAbi(["function cancelRemoval()"]), functionName: "cancelRemoval" });
    assert.equal((await net.ownersExecute(await net.txOf(net.guard, cancel))).status, "success");
    assert.equal((await get("/health")).body.removalScheduled, null);
  });

  test("the approver key never appears in any response or log line", () => {
    const key = net.approverKey.toLowerCase().slice(2);
    const log = readFileSync(LOG, "utf8");
    const lines = log.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { decision: string });
    assert.equal(lines.filter((l) => l.decision === "allow" || l.decision === "block").length, 7, "every decided check was logged");
    // 6 bad requests were sent; the one that isn't JSON at all is refused by fastify before reaching Gorget.
    assert.equal(lines.filter((l) => l.decision === "invalid").length, 5, "every rejected request was logged");
    for (const text of [...bodies, log]) assert.ok(!text.toLowerCase().includes(key));
  });
});
