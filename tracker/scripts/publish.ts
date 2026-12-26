// Step 39: copy the scanner's outputs into tracker/data/published/ with only the public fields.
// usage: tsx scripts/publish.ts [--from data/live] [--to data/published]
// Fails closed: any missing or malformed input, or anything that looks like a secret, stops it before a file is written.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot, looksSecret } from "../src/live-core.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const root = join(import.meta.dirname, "..");
const FROM = arg("from", join(root, "data", "live"));
const TO = arg("to", join(root, "data", "published"));

const fail = (m: string): never => { console.error(`publish failed: ${m}`); process.exit(1); };
const read = (f: string, required: boolean) => {
  const p = join(FROM, f);
  if (!existsSync(p)) return required ? fail(`${p} missing`) : null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fail(`${p} is not valid JSON`); }
};

const HASH = /^0x[0-9a-f]{64}$/i;
const SHORT = /^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// incidents.json: newest first, public fields only.
const rawInc = read("incidents.json", true);
if (!Array.isArray(rawInc)) fail("incidents.json is not a list");
const incidents = (rawInc as any[]).map((x, i) => {
  if (!HASH.test(x.txHash ?? "")) fail(`incident ${i}: bad txHash`);
  if (!SHORT.test(x.safe ?? "")) fail(`incident ${i}: Safe address is not shortened`);
  if (!Array.isArray(x.rules) || !x.rules.length) fail(`incident ${i}: no rules`);
  if (!["event", "input", "module"].includes(x.source)) fail(`incident ${i}: bad source`);
  return {
    id: String(x.id), chain: String(x.chain), tx_hash: x.txHash, explorer: String(x.explorer), block: Number(x.block), time: String(x.time),
    safe: x.safe, rules: x.rules.map(String), details: (x.details ?? []).map(String),
    usd_at_risk: Number(x.usd_at_risk), usd_moved: Number(x.usd_moved), executed: x.executed ?? null, source: x.source,
    ...(x.label ? { label: String(x.label) } : {}),
  };
}).sort((a, b) => b.block - a.block || a.id.localeCompare(b.id));

// stats.json: as written by the scanner (counts, checkpoints, notes). Each chain must have a checkpoint.
const stats = read("stats.json", true);
if (!stats?.chains || typeof stats.chains !== "object" || !Object.keys(stats.chains).length) fail("stats.json has no chains");
for (const [k, c] of Object.entries<any>(stats.chains)) if (!(Number(c?.lastBlock) > 0)) fail(`stats.json: chain ${k} has no checkpoint`);

// modules.json: Safes seen with modules enabled; the Safe address is shortened as in incidents.
const rawMods = read("modules.json", false) ?? {};
const modules: Record<string, any[]> = {};
for (const [chain, safes] of Object.entries<any>(rawMods)) {
  modules[chain] = Object.entries<any>(safes).map(([safe, m]) => {
    if (!ADDR.test(safe)) fail(`modules.json: bad Safe address on ${chain}`);
    if (!["ok", "unknown"].includes(m.status)) fail(`modules.json: bad status for a Safe on ${chain}`);
    return {
      safe: short(safe), status: m.status, modules: (m.modules ?? []).map(String), more_than_10: !!m.moreThan10,
      checked_at_block: Number(m.checkedAtBlock), checked_at: String(m.checkedAt),
      recent_module_txs: (m.moduleTxsSeen ?? []).filter((h: string) => HASH.test(h)).slice(-10),
    };
  }).sort((a, b) => b.checked_at_block - a.checked_at_block || a.safe.localeCompare(b.safe));
}

const modulesOut = { generatedAt: new Date().toISOString(), note: "Safes seen in the scanned window that have Safe modules enabled (getModulesPaginated, first 10). Modules can execute without owner signatures and are not checked by a v1.4.1 Safe Guard. \"unknown\" = the list could not be read.", chains: modules };
const out: Record<string, unknown> = {
  "incidents.json": incidents,
  "stats.json": stats,
  "modules.json": modulesOut,
  // Step 42: the same small document the live feed serves, so the website can show this run as its snapshot when the
  // PC's live feed is off.
  "feed.json": (() => { try { return buildSnapshot({ live: null, stats, incidents, modules: modulesOut }); } catch (e: any) { return fail(`feed.json: ${e?.message ?? e}`); } })(),
};

// Secret guard: nothing that looks like a key may be published.
const key = process.env.ALCHEMY_API_KEY;
for (const [f, v] of Object.entries(out)) {
  const text = JSON.stringify(v);
  if (/alch_|PRIVATE_KEY|alchemy\.com\/v2\//i.test(text) || (key && key.length > 8 && text.includes(key))) fail(`${f} contains something that looks like a secret`);
  if (f === "feed.json" && looksSecret(text, [key, process.env.TRACKER_FEED_TOKEN])) fail(`${f} contains something that looks like a secret`);
}

mkdirSync(TO, { recursive: true });
for (const [f, v] of Object.entries(out)) {
  const p = join(TO, f);
  writeFileSync(`${p}.tmp`, JSON.stringify(v, null, 1) + "\n");
  renameSync(`${p}.tmp`, p);
}
console.log(`published ${incidents.length} incidents, ${Object.keys(stats.chains).length} chain(s), ${Object.values(modules).reduce((n, a) => n + a.length, 0)} Safes with modules → ${TO}`);
