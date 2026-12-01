// Step 16: real x402 v2 end to end, with the OFFICIAL @x402 packages (client + facilitator), our local merchant,
// the Rust Gorget co-signer and real Circle USDC on the local fork. No clock jumps here: the official
// facilitator checks expiry against the computer's clock, so the chain is set to the computer's time once.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { startNet, type Net } from "./lib/localnet.js";
import { startServer, type Server } from "./lib/server.js";
import { serverEnv } from "./lib/config.js";
import { startFacilitator, NETWORK, type Facilitator } from "./x402/facilitator.js";
import { startMerchant, type Merchant } from "./x402/merchant.js";
import { cosigningSigner, payX402, GorgetRefused } from "./x402/agent.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "data-x402");
const P = { gorget: 8795, facilitator: 8796, merchant: 8797, evil: 8798, internal: 8799 };
let net: Net, server: Server, facilitator: Facilitator, merchant: Merchant, evil: Merchant, internal: Merchant;
const rows: string[] = [];
const balanceOf = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const skip = process.env.GORGET_SERVER === "ts" ? "the agent path exists only in the Rust backend" : false;

before(async () => {
  if (skip) return;
  if (existsSync(DATA)) rmSync(DATA, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  net = await startNet();
  // Align the local chain with the computer's clock (the fork block is in the past).
  await net.real.request({ method: "evm_setNextBlockTimestamp" as never, params: [Math.floor(Date.now() / 1000)] as never });
  await net.real.request({ method: "evm_mine" as never, params: [] as never });
  facilitator = await startFacilitator(net.realUrl, net.keys.facilitator, P.facilitator);
  const common = { asset: net.circleUsdc, amount: "1000000", facilitatorUrl: facilitator.url };
  merchant = await startMerchant({ port: P.merchant, payTo: net.who.merchant, ...common });
  evil = await startMerchant({ port: P.evil, payTo: net.who.attacker, ...common });       // a malicious server
  internal = await startMerchant({ port: P.internal, payTo: net.who.merchant, ...common }); // an address Gorget must never call
  server = await startServer(serverEnv(net, DATA, { merchantOrigin: merchant.url }), P.gorget);
}, { timeout: 300_000 });
after(async () => {
  if (rows.length) console.log("\n| # | Case | Result |\n|---|---|---|\n" + rows.join("\n"));
  await server?.stop();
  for (const s of [merchant, evil, internal, facilitator]) await s?.stop().catch(() => undefined);
  net?.stop();
});

const signerFor = (resource: string) => cosigningSigner({ wallet: net.agentWallet, agentKey: net.keys.agent, gorgetUrl: server.url, resource });
const usdc = (who: Hex) => net.real.readContract({ address: net.circleUsdc, abi: balanceOf, functionName: "balanceOf", args: [who] });
async function refusal(p: Promise<unknown>): Promise<string[]> {
  try { await p; } catch (e) {
    if (e instanceof GorgetRefused) return [...new Set(e.reasons.map((r) => r.rule))].sort();
    throw e;
  }
  throw new Error("expected Gorget to refuse");
}

describe("x402 v2 with the official @x402 packages", { skip }, () => {
  test("A0 · honest agent buys the forecast: 402 → Gorget co-signs → official facilitator verifies (ERC-1271) and settles", async () => {
    const before = await usdc(net.who.merchant);
    const hitsBefore = merchant.hits;
    const r = await payX402(merchant.resourceUrl, signerFor(merchant.resourceUrl));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.forecast, "Sunny, 24°C");
    assert.equal(r.settlement?.success, true);
    assert.match(r.settlement?.transaction ?? "", /^0x[0-9a-f]{64}$/);
    assert.equal(r.settlement?.network, NETWORK);
    assert.equal(await usdc(net.who.merchant), before + 1_000_000n);
    assert.equal(merchant.hits - hitsBefore, 3, "agent's GET, Gorget's own price check, agent's paid GET");
    assert.ok(facilitator.calls.verify >= 1 && facilitator.calls.settle >= 1);
    rows.push(`| A0 | honest agent, real x402 v2 flow | 200 + forecast; settled ${r.settlement.transaction.slice(0, 10)}…; merchant +1 USDC; Gorget checked the price itself |`);
  });

  test("official facilitator: an agent-only signature is invalid; the co-signed one is valid", async () => {
    const pr = decodePaymentRequiredHeader((await fetch(merchant.resourceUrl)).headers.get("payment-required")!);
    const agent = privateKeyToAccount(net.keys.agent);
    const agentOnly = { address: net.agentWallet, signTypedData: async (td: any) => { const s = await agent.signTypedData(td); return `0x${s.slice(2)}${s.slice(2)}` as Hex; } };
    const payloadBad = await x402Client.fromConfig({ schemes: [{ network: NETWORK as any, client: new ExactEvmScheme(agentOnly as any) }] }).createPaymentPayload(pr as any);
    const v = await (await fetch(`${facilitator.url}/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x402Version: 2, paymentPayload: payloadBad, paymentRequirements: (pr as any).accepts[0] }) })).json();
    assert.equal(v.isValid, false, "agent key alone is rejected by the official facilitator");
    const payloadGood = await x402Client.fromConfig({ schemes: [{ network: NETWORK as any, client: new ExactEvmScheme(signerFor(merchant.resourceUrl) as any) }] }).createPaymentPayload(pr as any);
    const ok = await (await fetch(`${facilitator.url}/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x402Version: 2, paymentPayload: payloadGood, paymentRequirements: (pr as any).accepts[0] }) })).json();
    assert.equal(ok.isValid, true, JSON.stringify(ok));
    rows.push(`| A7 | official /verify: agent-only vs co-signed (ERC-1271 path) | agent-only: isValid=false (${v.invalidReason}); co-signed: isValid=true |`);
  });

  test("A3 · forged quote: the agent signs 5 USDC though the server's 402 says 1 → Gorget's own price check refuses (AR4)", async () => {
    const paid = merchant.paid;
    const rules = await refusal(payX402(merchant.resourceUrl, signerFor(merchant.resourceUrl), {
      tamper: (pr) => { pr.accepts[0].amount = "5000000"; return pr; }, spendControls: false,
    }));
    assert.deepEqual(rules, ["AR4"]);
    assert.equal(merchant.paid, paid, "nothing paid");
    rows.push("| A3 | forged quote (5 vs the server's 1), agent's own caps switched off | Gorget refused: AR4 (price from the merchant's real 402) |");
  });

  test("A1 · malicious server whose 402 says payTo = attacker → refused (AR3); Gorget never contacts that server", async () => {
    const hits = evil.hits;
    const rules = await refusal(payX402(evil.resourceUrl, signerFor(evil.resourceUrl), { spendControls: false }));
    assert.ok(rules.includes("AR3"), rules.join());
    assert.equal(evil.hits - hits, 1, "only the agent's own GET; Gorget did not fetch it");
    rows.push(`| A1 | malicious server (payTo = attacker) | Gorget refused: ${rules.join("+")}; server contacted by Gorget: 0 times |`);
  });

  test("SSRF guard: a resource URL outside the merchant's allowed origin is never fetched by Gorget", async () => {
    const hits = internal.hits;
    const rules = await refusal(payX402(internal.resourceUrl, signerFor(internal.resourceUrl), { spendControls: false }));
    assert.deepEqual(rules, ["AR4"]);
    assert.equal(internal.hits - hits, 1, "only the agent's own GET");
    rows.push("| SSRF | resource on another origin, payTo = allowed merchant | Gorget refused: AR4 (not under an allowed origin, not fetched); 0 requests from Gorget |");
  });

  test("merchant unreachable during Gorget's price check → refused (fail closed)", async () => {
    const pr = decodePaymentRequiredHeader((await fetch(merchant.resourceUrl)).headers.get("payment-required")!);
    await merchant.stop();
    const client = x402Client.fromConfig({ schemes: [{ network: NETWORK as any, client: new ExactEvmScheme(signerFor(merchant.resourceUrl) as any) }] });
    const rules = await refusal(client.createPaymentPayload(pr as any));
    assert.deepEqual(rules, ["AR4"]);
    rows.push("| down | merchant goes offline before Gorget's price check | Gorget refused: AR4 (price unavailable) |");
  });

  test("no key appears in Gorget's output or files", () => {
    const files = readFileSync(join(DATA, "checks.log"), "utf8") + readFileSync(join(DATA, "agent-reservations.json"), "utf8");
    for (const key of [net.keys.cosigner, net.keys.approver, net.keys.agent, net.keys.facilitator]) {
      const k = key.toLowerCase().slice(2);
      for (const text of [...server.output, files]) assert.ok(!text.toLowerCase().includes(k));
    }
  });
});
