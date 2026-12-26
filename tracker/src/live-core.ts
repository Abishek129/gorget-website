// Step 42: pure helpers for the live tracker (scripts/live.ts) and its feed (scripts/feed.ts), kept here so they are tested.
import { createHash, timingSafeEqual } from "node:crypto";

export type LiveChain = { lastBlock: number; lastBlockTime: string | null; lagSec: number | null; lastScanAt: string; lastScanOk: boolean; failuresInARow: number };

/** Seconds to wait before the next round: none while a chain is behind (or its lag is unknown); a short pause when
 *  every chain is close to the tip; a back-off when scans keep failing (e.g. an RPC is down), up to 5 minutes. */
export function idleSeconds(chains: Record<string, LiveChain>): number {
  const cs = Object.values(chains);
  if (!cs.length) return 0;
  const worstFailures = Math.max(...cs.map((c) => c.failuresInARow));
  if (worstFailures > 0) return Math.min(300, 15 * 2 ** Math.min(worstFailures - 1, 5));
  const caughtUp = cs.every((c) => c.lagSec !== null && c.lagSec < 180);
  return caughtUp ? 30 : 0;
}

/** Constant-time check of "Authorization: Bearer <token>". Both sides are hashed first, so lengths never leak. */
export function tokenOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  if (!m || !token) return false;
  const a = createHash("sha256").update(m[1]!).digest(), b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

/** A feed token must be long and random-looking: 32–256 printable characters, no spaces. */
export function feedTokenProblem(t: string | undefined): string | null {
  if (!t) return "TRACKER_FEED_TOKEN is not set";
  if (t.length < 32 || t.length > 256) return "TRACKER_FEED_TOKEN must be 32–256 characters";
  if (!/^[\x21-\x7e]+$/.test(t)) return "TRACKER_FEED_TOKEN must be printable characters without spaces";
  return null;
}

export const FEED_MAX_INCIDENTS = 100;
export const FEED_MAX_MODULE_SAFES = 50;
export const FEED_STATS_DAYS = 7;

const HASH = /^0x[0-9a-f]{64}$/i;
const SHORT = /^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/;
const num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0);

const CHAIN_NAMES: Record<string, string> = { base: "Base", ethereum: "Ethereum" };

/** The one document the feed serves, built only from the published (already public) files, with fields picked one by
 *  one: nothing new can slip through if the scanner's files gain a field. Small, so ngrok's free 1 GB lasts. */
export function buildSnapshot(files: { live: any; stats: any; incidents: any; modules: any }, now = new Date()) {
  const { live, stats, incidents, modules } = files;
  if (!stats?.chains || !Array.isArray(incidents)) throw new Error("published files missing or malformed");
  const since = new Date(now.getTime() - FEED_STATS_DAYS * 86400_000).toISOString().slice(0, 10);
  const chains: Record<string, any> = {};
  const gapNotes: string[] = [];
  for (const [k, c] of Object.entries<any>(stats.chains)) {
    const days: Record<string, any> = {};
    for (const [d, v] of Object.entries<any>(c?.days ?? {})) if (d >= since) days[d] = {
      safeTxs: num(v.safeTxs), allSafeExecutions: num(v.allSafeExecutions), usdScanned: num(v.usdScanned), flaggedTxs: num(v.flaggedTxs),
      usdAtRisk: num(v.usdAtRisk), byRule: { ...(v.byRule ?? {}) }, moduleTxs: num(v.moduleTxs), moduleFlagged: num(v.moduleFlagged),
      moduleUsdMoved: num(v.moduleUsdMoved), moduleUsdAtRisk: num(v.moduleUsdAtRisk), moduleByRule: { ...(v.moduleByRule ?? {}) },
      usdOtherTokens: num(v.usdOtherTokens), // Step 45: non-major token value above $1M per transfer, not in usdScanned
    };
    const lc = live?.chains?.[k];
    // Step 43: block ranges that were skipped (never scanned), shown openly instead of silently missing.
    const gaps = (Array.isArray(c?.gaps) ? c.gaps : []).map((g: any) => ({ fromBlock: num(g.fromBlock), toBlock: num(g.toBlock),
      fromTime: String(g.fromTime ?? ""), toTime: String(g.toTime ?? ""), reason: String(g.reason ?? "") }));
    for (const g of gaps) gapNotes.push(`Not scanned: ${CHAIN_NAMES[k] ?? k} blocks ${g.fromBlock}–${g.toBlock} (${g.fromTime} to ${g.toTime}). Reason: ${g.reason}. Totals for those days are incomplete.`);
    chains[k] = { lastBlock: num(c?.lastBlock), days, gaps,
      live: lc ? { lastBlockTime: lc.lastBlockTime ?? null, lagSec: lc.lagSec ?? null, lastScanAt: String(lc.lastScanAt ?? ""), lastScanOk: !!lc.lastScanOk } : null };
  }
  const inc = incidents.slice(0, FEED_MAX_INCIDENTS).map((x: any) => {
    if (!HASH.test(x.tx_hash ?? "") || !SHORT.test(x.safe ?? "")) throw new Error("incident not in published form");
    return { id: String(x.id), chain: String(x.chain), tx_hash: x.tx_hash, explorer: String(x.explorer), block: num(x.block), time: String(x.time),
      safe: x.safe, rules: (x.rules ?? []).map(String), details: (x.details ?? []).map(String), usd_at_risk: num(x.usd_at_risk),
      usd_moved: num(x.usd_moved), executed: x.executed ?? null, source: String(x.source), ...(x.label ? { label: String(x.label) } : {}) };
  });
  const mods: Record<string, any> = {};
  for (const [k, list] of Object.entries<any>(modules?.chains ?? {})) {
    const arr = Array.isArray(list) ? list : [];
    mods[k] = { withModules: arr.filter((m) => m.status === "ok").length, unknown: arr.filter((m) => m.status === "unknown").length,
      latest: arr.slice(0, FEED_MAX_MODULE_SAFES).map((m) => {
        if (!SHORT.test(m.safe ?? "")) throw new Error("module entry not in published form");
        return { safe: m.safe, status: String(m.status), modules: (m.modules ?? []).map(String), more_than_10: !!m.more_than_10, checked_at: String(m.checked_at ?? "") };
      }) };
  }
  return {
    kind: "gorget-tracker-feed", version: 1, servedAt: now.toISOString(),
    live: live ? { startedAt: String(live.startedAt ?? ""), updatedAt: String(live.updatedAt ?? ""), rounds: num(live.rounds), lastPublishOk: !!live.lastPublishOk } : null,
    last7Days: stats.last7Days ?? null, modulesLast7Days: stats.modulesLast7Days ?? null,
    chains, incidents: inc, incidentsTotal: incidents.length, modules: mods, notes: [...gapNotes, ...(Array.isArray(stats.notes) ? stats.notes.map(String) : [])],
  };
}

/** Last line of defence before anything leaves the PC: nothing that looks like a key or an RPC URL with a key. */
export function looksSecret(text: string, extra: (string | undefined)[] = []): boolean {
  if (/alch_|PRIVATE_KEY|alchemy\.com\/v2\/|infura\.io\/v3\/|[?&](api[_-]?key|token)=/i.test(text)) return true;
  if (/\b0x[0-9a-fA-F]{64}\b/.test(text.replace(/"(tx_hash|id)":"[^"]*"/g, "").replace(/\/tx\/0x[0-9a-fA-F]{64}/g, ""))) return true; // a bare 32-byte hex outside tx ids = possible private key
  return extra.some((s) => !!s && s.length > 8 && text.includes(s));
}
