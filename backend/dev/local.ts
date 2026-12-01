// Manual local run: two throw-away local chains + the Gorget API on http://127.0.0.1:8787.
// Start with scripts/start-local.sh; stop with Ctrl+C (the chains vanish with it).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, getAddress } from "viem";
import { startLocalnet, erc20Abi } from "../test/helpers/localnet.js";
import { Gorget } from "../src/check.js";
import { loadPolicy } from "../src/policy.js";
import { buildServer } from "../src/server.js";

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const net = await startLocalnet();
const policyFile = join(backendDir, "policy", "demo-safe.json");
const policy = loadPolicy(policyFile);
if (!policy.tokens.has(getAddress(net.usdc))) {
  net.stop();
  throw new Error(`demo-safe.json lists a different token than the local MockUSDC (${net.usdc})`);
}
const g = new Gorget({
  realRpcUrl: net.realUrl, simRpcUrl: net.simUrl, safe: net.safe, guard: net.guard, approverKey: net.approverKey,
  policyFile, ledgerStartBlock: net.safeDeployBlock, checkLog: join(backendDir, "data", "checks.log"), host: "127.0.0.1", port: 8787,
}, policy);
await g.init();
const app = buildServer(g);
await app.listen({ host: "127.0.0.1", port: 8787 });

// An example request body you can send with curl: 8,000 mUSDC to the designer.
const tx = await net.txOf(net.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [net.accounts.designer, 8_000n * 10n ** 6n] }));
const example = join(backendDir, "data", "example-check.json");
mkdirSync(dirname(example), { recursive: true });
writeFileSync(example, JSON.stringify({
  safe: net.safe,
  tx: { ...tx, value: tx.value.toString(), safeTxGas: "0", baseGas: "0", gasPrice: "0", nonce: Number(tx.nonce) },
}, null, 2));

console.log(`
Gorget is running (LOCAL chains only, nothing public).
  API:      http://127.0.0.1:8787   (Safe ${net.safe}, guard ${net.guard})
  Chains:   real ${net.realUrl}, simulation ${net.simUrl}
  Try:      curl http://127.0.0.1:8787/health
            curl -X POST http://127.0.0.1:8787/check -H "content-type: application/json" -d @backend/data/example-check.json
            curl http://127.0.0.1:8787/ledger
  Log:      backend/data/checks.log
Press Ctrl+C to stop.`);

const shutdown = async () => { g.close(); await app.close(); net.stop(); process.exit(0); };
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
