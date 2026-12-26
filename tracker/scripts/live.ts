// Step 42: run the tracker nonstop on this PC, close behind the chain tip.
// usage: tsx scripts/live.ts [--out data/pc-live] [--pub data/pc-published] [--first-hours 1]
// Each round: scan Base (a few minutes of chain), scan Ethereum, publish the public files, write live.json (how far
// behind each chain is). The chains run one after the other because they share the same output files. Ctrl+C stops it.
// Read-only like the scanner itself: no keys, no transactions.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHAINS } from "../src/config.ts";
import { Rpc } from "../src/rpc.ts";
import { idleSeconds, type LiveChain } from "../src/live-core.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const root = join(import.meta.dirname, "..");
const OUT = arg("out", join(root, "data", "pc-live"));
const PUB = arg("pub", join(root, "data", "pc-published"));
const FIRST_HOURS = arg("first-hours", "1"); // a fresh start covers only the last hour, so the page is live quickly
// Windows per round: Base 30 × 100 blocks = 10 min of chain (about 4–5 min of work on free RPCs); Ethereum 6 × 50
// blocks = 1 h of chain (Step 50a: Flashbots now allows 50 blocks per request; before it was 1 × 2,000). So Ethereum
// gets a turn at least every few minutes even while Base catches up, and keeps up with its ~10 min of chain per round.
const ROUND: { chain: string; windows: number }[] = [{ chain: "base", windows: 30 }, { chain: "ethereum", windows: 6 }];

let child: ChildProcess | null = null;
let stopping = false;
const stop = () => { stopping = true; child?.kill(); console.log("stopping after the current step…"); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const stamp = () => new Date().toISOString().slice(11, 19);

// Runs a tracker script with the same Node and tsx; output goes straight to this console. Resolves with the exit code.
function run(script: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    child = spawn(process.execPath, ["--import", "tsx", join(root, script), ...args], { cwd: root, stdio: "inherit" });
    child.on("exit", (code) => { child = null; resolve(code ?? 1); });
    child.on("error", () => { child = null; resolve(1); });
  });
}

const readJson = (f: string) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f: string, v: unknown) => { writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 1) + "\n"); renameSync(`${f}.tmp`, f); };

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(PUB, { recursive: true });
  const rpcs = Object.fromEntries(ROUND.map(({ chain }) => [chain, new Rpc(CHAINS[chain]!, 15_000, 3)]));
  const live = { startedAt: new Date().toISOString(), updatedAt: "", rounds: 0, chains: {} as Record<string, LiveChain> };
  console.log(`[${stamp()}] live tracker: scanning into ${OUT}, publishing to ${PUB}`);

  while (!stopping) {
    for (const { chain, windows } of ROUND) {
      if (stopping) break;
      const fresh = !readJson(join(OUT, "stats.json"))?.chains?.[chain]?.lastBlock;
      const code = await run("src/scan.ts", ["--chain", chain, "--out", OUT, "--max-windows", String(windows), ...(fresh ? ["--hours", FIRST_HOURS] : [])]);
      const c = (live.chains[chain] ??= { lastBlock: 0, lastBlockTime: null, lagSec: null, lastScanAt: "", lastScanOk: false, failuresInARow: 0 });
      c.lastScanAt = new Date().toISOString();
      c.lastScanOk = code === 0;
      c.failuresInARow = code === 0 ? 0 : c.failuresInARow + 1;
      if (code !== 0) console.log(`[${stamp()}] ${chain}: scan failed (exit ${code}); the next round retries from the checkpoint`);
      // How far behind: the checkpoint block's time vs now. Never the RPC error text (it could contain a key).
      c.lastBlock = Number(readJson(join(OUT, "stats.json"))?.chains?.[chain]?.lastBlock ?? 0);
      try {
        const b = c.lastBlock ? await rpcs[chain]!.one<any>("eth_getBlockByNumber", [`0x${c.lastBlock.toString(16)}`, false]) : null;
        c.lastBlockTime = b ? new Date(Number(b.timestamp) * 1000).toISOString() : null;
        c.lagSec = b ? Math.max(0, Math.round(Date.now() / 1000 - Number(b.timestamp))) : null;
      } catch { c.lagSec = null; }
    }
    if (stopping) break;
    // Publish: same public fields and secret check as the GitHub Actions run. A failed publish keeps the last good files.
    const pub = existsSync(join(OUT, "stats.json")) ? await run("scripts/publish.ts", ["--from", OUT, "--to", PUB]) : 1;
    live.rounds++;
    live.updatedAt = new Date().toISOString();
    writeJson(join(PUB, "live.json"), { ...live, lastPublishOk: pub === 0 });
    const lags = Object.entries(live.chains).map(([k, c]) => `${k} ${c.lagSec === null ? "?" : `${c.lagSec}s`} behind`).join(", ");
    const idle = idleSeconds(live.chains);
    console.log(`[${stamp()}] round ${live.rounds} done: ${lags}${pub === 0 ? "" : " · publish FAILED (old files kept)"}${idle ? ` · waiting ${idle}s` : ""}`);
    if (idle) await sleep(idle);
  }
  console.log("live tracker stopped");
}

main().catch((e) => { console.error(`live tracker failed: ${e?.message ?? e}`); process.exit(1); });
