// Start the demo runner (Phase 8 / Step 19): bash scripts/start-demo.sh
//   RUNNER_PUBLIC=sepolia (default): public cards run on the deployed demo on PUBLIC Base Sepolia (test money only)
//   RUNNER_PUBLIC=local:             public cards run on a local stand-in chain instead (free; used by the tests)
// Local-fork cards always run on a private local fork that is reset before every run. Ctrl+C stops everything.
import { localTarget, publicTarget, type Target } from "./targets.js";
import { startRunner } from "./server.js";

const mode = process.env.RUNNER_PUBLIC ?? "sepolia";
if (mode !== "sepolia" && mode !== "local") throw new Error("RUNNER_PUBLIC must be sepolia or local");
if (mode === "sepolia" && process.env.GORGET_PUBLIC_TESTNET !== "yes") throw new Error("Refusing: set GORGET_PUBLIC_TESTNET=yes to run public cards on Base Sepolia (or RUNNER_PUBLIC=local).");

const started: Target[] = [];
const stopAll = async () => { for (const t of started) await t.stop().catch(() => undefined); };
try {
  const publicT = mode === "sepolia"
    ? await publicTarget({ gorget: 8811, facilitator: 8816, merchant: 8817, evil: 8818 })
    : await localTarget({ network: "local stand-in", resettable: false, chain: { real: 8945, sim: 8946 }, ports: { gorget: 8811, facilitator: 8816, merchant: 8817, evil: 8818 } });
  started.push(publicT);
  const localT = await localTarget({ network: "local fork", resettable: true, chain: { real: 8845, sim: 8846 }, ports: { gorget: 8812, facilitator: 8813, merchant: 8814, evil: 8815 } });
  started.push(localT);
  const runner = await startRunner({ port: 8810, publicT, localT, allowedOrigin: "http://localhost:3000" });
  console.log(`\nGorget demo runner ready: ${runner.url}   (public cards: ${publicT.network}; local cards: local fork)`);
  console.log(`  try: curl ${runner.url}/api/scenarios   ·   curl -X POST ${runner.url}/api/scenarios/bybit-replay/run`);
  const shutdown = async () => { await runner.stop(); await stopAll(); process.exit(0); };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
} catch (e) {
  await stopAll();
  console.error(`Demo runner refused to start: ${(e as Error).message}`);
  process.exit(1);
}
