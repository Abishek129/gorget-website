// Manual local run (scripts/start-local.sh): a local fork of Base Sepolia with the test token, Safe, guard and
// AI-agent wallet deployed (owners sign for real), an x402 facilitator (official @x402 packages), a paid
// weather API, a malicious copy of it, and the Gorget server on http://127.0.0.1:8787.
// Default backend: Rust (GORGET_SERVER=ts for the TypeScript reference, treasury only). LOCAL ONLY. Ctrl+C stops all.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startNet, REPO } from "../lib/localnet.js";
import { serverEnv } from "../lib/config.js";
import { startServer } from "../lib/server.js";
import { pay, USDC } from "../lib/scenarios.js";
import { startFacilitator } from "../x402/facilitator.js";
import { startMerchant } from "../x402/merchant.js";

const PORT = 8787;
export const DEV_PORTS = { gorget: PORT, facilitator: 8790, merchant: 8791, evil: 8792 };
const data = join(REPO, "data");
mkdirSync(data, { recursive: true });

const net = await startNet();
// The official x402 facilitator checks expiry against the computer's clock: align the local chain with it.
await net.real.request({ method: "evm_setNextBlockTimestamp" as never, params: [Math.floor(Date.now() / 1000)] as never });
await net.real.request({ method: "evm_mine" as never, params: [] as never });
const facilitator = await startFacilitator(net.realUrl, net.keys.facilitator, DEV_PORTS.facilitator);
const common = { asset: net.circleUsdc, amount: "1000000", facilitatorUrl: facilitator.url };
const merchant = await startMerchant({ port: DEV_PORTS.merchant, payTo: net.who.merchant, ...common });
const evil = await startMerchant({ port: DEV_PORTS.evil, payTo: net.who.attacker, ...common });

let server;
try {
  server = await startServer(serverEnv(net, data, { merchantOrigin: merchant.url }), PORT);
} catch (e) {
  net.stop();
  throw e;
}

// Example treasury request: 8,000 mUSDC to the designer.
const tx = await net.owners.txOf(net.usdc, pay(net.who.designer, USDC(8_000n)));
writeFileSync(join(data, "example-check.json"), JSON.stringify({
  safe: net.safe,
  tx: { ...tx, value: "0", safeTxGas: "0", baseGas: "0", gasPrice: "0", nonce: Number(tx.nonce) },
}, null, 2));
// Where things are, for the agent demo (addresses and URLs only, no keys).
writeFileSync(join(data, "dev-stack.json"), JSON.stringify({
  gorget: server.url, chain: net.realUrl, agentWallet: net.agentWallet, circleUsdc: net.circleUsdc,
  merchant: { payTo: net.who.merchant, resource: merchant.resourceUrl }, evil: { payTo: net.who.attacker, resource: evil.resourceUrl },
}, null, 2));

console.log(`
Gorget (${server.name}) is running. LOCAL chains only, nothing public.
  API:        ${server.url}   (Safe ${net.safe}, guard ${net.guard}, agent wallet ${net.agentWallet})
  Chain:      ${net.realUrl}
  x402:       weather API ${merchant.resourceUrl} · malicious copy ${evil.resourceUrl} · facilitator ${facilitator.url}
  Treasury:   curl ${server.url}/health
              curl -X POST ${server.url}/check -H "content-type: application/json" -d @data/example-check.json
              curl ${server.url}/ledger
  AI agent:   bash scripts/agent-demo.sh honest | injected-payto | forged-quote
  Log:        data/checks.log
Press Ctrl+C to stop.`);

const shutdown = async () => {
  await server.stop();
  for (const s of [merchant, evil, facilitator]) await s.stop().catch(() => undefined);
  net.stop();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
