// Phase 7 / Step 18 "done when" checks on PUBLIC Base Sepolia (test money only). Opt-in:
//   GORGET_PUBLIC_TESTNET=yes npm run test:sepolia
// Uses deployments/base-sepolia.json + the fresh test keys in .env, runs the Rust gorget server against the public
// RPC (200-block log ranges, ETH outflows from the Safe's own event + rule R12), our local x402 merchant and the
// official facilitator. Every on-chain result is printed with an explorer link. The data folder is KEPT between
// runs on purpose (agent reservations must never be forgotten).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, encodeFunctionData, getAddress, http, keccak256, parseAbi, toHex, type Address, type Hex, type PublicClient } from "viem";
import { baseSepolia } from "viem/chains";
import { REPO, MULTISEND_CALL_ONLY, SAFE_L2, GUARD_SLOT } from "./lib/localnet.js";
import { Owners } from "./lib/owners.js";
import { startServer, get, post, type Server } from "./lib/server.js";
import { bybitTransfer, pay } from "./lib/scenarios.js";
import { startFacilitator, type Facilitator } from "./x402/facilitator.js";
import { startMerchant, type Merchant } from "./x402/merchant.js";
import { cosigningSigner, payX402, GorgetRefused } from "./x402/agent.js";

if (process.env.GORGET_PUBLIC_TESTNET !== "yes") throw new Error("Refusing: set GORGET_PUBLIC_TESTNET=yes to run tests on public Base Sepolia.");
const DATA = join(dirname(fileURLToPath(import.meta.url)), "data-sepolia");
const P = { gorget: 8801, facilitator: 8802, merchant: 8803, evil: 8804 };
const EXPLORER = "https://sepolia.basescan.org";
const RPC = process.env.BASE_SEPOLIA_RPC_URL ?? "https://sepolia.base.org";
const dep = JSON.parse(readFileSync(join(REPO, "deployments", "base-sepolia.json"), "utf8"));
const key = (n: string): Hex => {
  const v = process.env[n];
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${n} missing in .env`);
  return v as Hex;
};
const label = (l: string) => getAddress(keccak256(toHex(`gorget-demo:${l}`)).slice(0, 42));
const WHO = { designer: label("designer"), payroll: label("payroll"), merchant: label("weather-merchant"), attacker: label("attacker") };
const CIRCLE_USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e");

let pc: PublicClient, owners: Owners, server: Server, facilitator: Facilitator, merchant: Merchant, evil: Merchant;
const rows: string[] = [];
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const bal = (token: Address, who: Address) => pc.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] });

before(async () => {
  pc = createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(RPC, { retryCount: 3, retryDelay: 500 }) }) as PublicClient;
  assert.equal(await pc.getChainId(), 84532, "Base Sepolia only");
  mkdirSync(DATA, { recursive: true });
  owners = new Owners(pc, RPC, [key("OWNER1_PRIVATE_KEY"), key("OWNER2_PRIVATE_KEY"), key("OWNER3_PRIVATE_KEY")], dep.safe);
  facilitator = await startFacilitator(RPC, key("FACILITATOR_PRIVATE_KEY"), P.facilitator);
  const common = { asset: CIRCLE_USDC, amount: "10000", facilitatorUrl: facilitator.url }; // 0.01 USDC per forecast
  merchant = await startMerchant({ port: P.merchant, payTo: WHO.merchant, ...common });
  evil = await startMerchant({ port: P.evil, payTo: WHO.attacker, ...common });
  const policyFile = join(DATA, "policy.json");
  writeFileSync(policyFile, JSON.stringify({
    maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: 20, ethPriceUsd: 3000,
    tokens: [
      { symbol: "mUSDC", address: dep.mockUsdc, decimals: 6, priceUsd: 1 },
      { symbol: "USDC", address: CIRCLE_USDC, decimals: 6, priceUsd: 1 },
    ],
    allowedRecipients: [WHO.designer, WHO.payroll, dep.agentWallet],
    allowedDelegatecallTargets: [MULTISEND_CALL_ONLY], allowedSpenders: [], approvalTtlSeconds: 300,
    ethDirectPaymentsOnly: true, // rule R12: lets the ledger read ETH outflows from the Safe's own event (no traces on the public RPC)
    agent: {
      token: CIRCLE_USDC, allowedMerchants: [WHO.merchant],
      merchantOrigins: [{ merchant: WHO.merchant, origin: merchant.url }],
      maxPerPaymentUsd: 1, dailyCapUsd: 5, maxPaymentsPerHour: 10, walletTopUpCapUsd: 10,
    },
  }, null, 2));
  server = await startServer({
    REAL_RPC_URL: RPC, SAFE_ADDRESS: dep.safe, GUARD_ADDRESS: dep.guard, APPROVER_PRIVATE_KEY: key("APPROVER_PRIVATE_KEY"),
    POLICY_FILE: policyFile, LEDGER_START_BLOCK: String(dep.safeDeployBlock), CHECK_LOG: join(DATA, "checks.log"),
    LOG_RANGE_BLOCKS: "200", ETH_OUTFLOW_SOURCE: "safe-event",
    AGENT_WALLET_ADDRESS: dep.agentWallet, GORGET_COSIGNER_PRIVATE_KEY: key("GORGET_COSIGNER_PRIVATE_KEY"),
    AGENT_RESERVATIONS_FILE: join(DATA, "agent-reservations.json"),
  }, P.gorget);
}, { timeout: 600_000 });

after(async () => {
  if (rows.length) console.log("\n| Check | Gorget | On-chain proof |\n|---|---|---|\n" + rows.join("\n"));
  await server?.stop();
  for (const s of [merchant, evil, facilitator]) await s?.stop().catch(() => undefined);
});

async function check(to: Address, data: Hex, op: 0 | 1 = 0) {
  const tx = await owners.txOf(to, data, op);
  const r = await post(server.url, "/check", {
    safe: dep.safe, tx: { to: tx.to, value: "0", data: tx.data, operation: op, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: tx.gasToken, refundReceiver: tx.refundReceiver, nonce: Number(tx.nonce) },
  });
  assert.equal(r.unreachable, false, "Gorget unreachable");
  return { tx, body: (r as { body: any }).body };
}
const rules = (b: any) => [...new Set((b.reasons as { rule: string }[]).map((x) => x.rule))].sort();
const slot0 = async () => getAddress(`0x${((await pc.getStorageAt({ address: dep.safe, slot: "0x0000000000000000000000000000000000000000000000000000000000000000" })) ?? "0x").slice(-40)}`);

describe("Gorget on PUBLIC Base Sepolia (Phase 7 done-when)", () => {
  test("health: real chain, guard attached, in-process simulator, agent path on", async () => {
    const h = await get(server.url, "/health");
    assert.equal(h.unreachable, false);
    const b = (h as { body: any }).body;
    assert.equal(b.status, "ok", JSON.stringify(b));
    assert.equal(b.guardAttached, true);
    assert.equal(b.simulator, "in-process (revm)");
    assert.ok(b.agent, "agent path configured");
    rows.push(`| health | ok; guard attached; Safe nonce ${b.safeNonce}; agent wallet ${b.agent.wallet} | Safe ${EXPLORER}/address/${dep.safe} |`);
  });

  test("control: 100 mUSDC to the designer → ALLOW → executed on-chain", async () => {
    const before = await bal(dep.mockUsdc, WHO.designer);
    const { tx, body } = await check(dep.mockUsdc, pay(WHO.designer, 100n * 10n ** 6n));
    assert.equal(body.decision, "allow", JSON.stringify(body.reasons));
    const x = await owners.execute(tx);
    assert.equal(x.status, "success", `on-chain: ${x.reason}`);
    assert.equal(await bal(dep.mockUsdc, WHO.designer), before + 100n * 10n ** 6n);
    rows.push(`| control payment | ALLOW in ${body.latencyMs.decision} ms; approval ${EXPLORER}/tx/${body.approvalTx} | executed: ${EXPLORER}/tx/${x.txHash} |`);
  });

  test("Bybit replay: delegatecall rewriting slot 0 → BLOCK (R2+R3) → forced execution reverts on-chain", async () => {
    const { tx, body } = await check(dep.attackerSlotWriter, bybitTransfer(dep.drainImpl), 1);
    assert.equal(body.decision, "block");
    assert.deepEqual(rules(body), ["R2", "R3"], JSON.stringify(body.reasons));
    assert.equal(body.approvalTx, null);
    const x = await owners.execute(tx);
    assert.equal(x.status, "reverted");
    assert.equal(x.reason, "NotApproved");
    assert.equal(await slot0(), SAFE_L2, "slot 0 still points at SafeL2");
    assert.equal(getAddress(`0x${((await pc.getStorageAt({ address: dep.safe, slot: GUARD_SLOT })) ?? "0x").slice(-40)}`), getAddress(dep.guard));
    rows.push(`| Bybit replay | BLOCK R2+R3 in ${body.latencyMs.decision} ms | owners forced it anyway → reverted NotApproved: ${EXPLORER}/tx/${x.txHash} |`);
  });

  test("A0: AI agent buys the forecast over x402 → Gorget co-signs → official facilitator settles", async () => {
    const before = await bal(CIRCLE_USDC, WHO.merchant);
    const signer = cosigningSigner({ wallet: dep.agentWallet, agentKey: key("AGENT_PRIVATE_KEY"), gorgetUrl: server.url, resource: merchant.resourceUrl });
    const r = await payX402(merchant.resourceUrl, signer);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.settlement?.success, true);
    assert.equal(await bal(CIRCLE_USDC, WHO.merchant), before + 10_000n);
    rows.push(`| A0 agent pays over x402 | co-signed (price checked with the merchant itself) | settled 0.01 USDC: ${EXPLORER}/tx/${r.settlement.transaction} |`);
  });

  test("A1: prompt-injected agent pays a malicious server (payTo = attacker) → refused; that server never contacted by Gorget", async () => {
    const hits = evil.hits;
    const signer = cosigningSigner({ wallet: dep.agentWallet, agentKey: key("AGENT_PRIVATE_KEY"), gorgetUrl: server.url, resource: evil.resourceUrl });
    let refused: string[] = [];
    try { await payX402(evil.resourceUrl, signer, { spendControls: false }); } catch (e) {
      if (!(e instanceof GorgetRefused)) throw e;
      refused = [...new Set(e.reasons.map((x) => x.rule))].sort();
    }
    assert.ok(refused.includes("AR3"), `expected AR3, got ${refused.join()}`);
    assert.equal(evil.hits - hits, 1, "only the agent's own request");
    rows.push(`| A1 hacked agent pays attacker | refused ${refused.join("+")} | nothing sent (no co-signature exists) |`);
  });

  test("no key appears in Gorget's output or files", () => {
    const files = ["checks.log", "agent-reservations.json"].filter((f) => existsSync(join(DATA, f))).map((f) => readFileSync(join(DATA, f), "utf8")).join("\n");
    for (const n of ["APPROVER_PRIVATE_KEY", "GORGET_COSIGNER_PRIVATE_KEY", "AGENT_PRIVATE_KEY", "FACILITATOR_PRIVATE_KEY", "OWNER1_PRIVATE_KEY", "DEPLOYER_PRIVATE_KEY"]) {
      const k = key(n).toLowerCase().slice(2);
      for (const text of [...server.output, files]) assert.ok(!text.toLowerCase().includes(k), `${n} leaked`);
    }
  });
});

void encodeFunctionData;
