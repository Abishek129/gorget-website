// Step 39: when the runner's working folder (data/live, kept in the GitHub Actions cache) is missing, rebuild the
// scanner's checkpoint and incident list from the published files, so a lost cache neither re-scans nor drops history.
// The caches in state.json (genuine-Safe list, token volumes) are rebuilt by the next scan.
// usage: tsx scripts/seed-live.ts [--published data/published] [--live data/live]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const root = join(import.meta.dirname, "..");
const PUB = arg("published", join(root, "data", "published"));
const LIVE = arg("live", join(root, "data", "live"));

if (existsSync(join(LIVE, "stats.json"))) { console.log("data/live already has a checkpoint; nothing to seed"); process.exit(0); }
if (!existsSync(join(PUB, "stats.json"))) { console.log("no published files yet; the first scan starts fresh"); process.exit(0); }
const stats = JSON.parse(readFileSync(join(PUB, "stats.json"), "utf8"));
const inc = existsSync(join(PUB, "incidents.json")) ? JSON.parse(readFileSync(join(PUB, "incidents.json"), "utf8")) : [];
const back = (inc as any[]).map(({ tx_hash, ...x }) => ({ ...x, txHash: tx_hash }));
mkdirSync(LIVE, { recursive: true });
writeFileSync(join(LIVE, "stats.json"), JSON.stringify(stats, null, 1) + "\n");
writeFileSync(join(LIVE, "incidents.json"), JSON.stringify(back, null, 1) + "\n");
console.log(`seeded data/live from published files: ${Object.keys(stats.chains ?? {}).length} chain checkpoint(s), ${back.length} incidents`);
