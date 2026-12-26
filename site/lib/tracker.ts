// Step 42: data for the /tracker page. Server-side only: the feed address and token never reach the browser.
// Source: the live feed on the Gorget PC, reached through ngrok (see docs/TRACKER_FOR_WEBSITE.md). When the PC is off,
// the page says so ("offline"). If this server instance still holds data it received earlier, that data is shown with
// its age, never as live.

export type TrackerIncident = {
  id: string; chain: string; tx_hash: string; explorer: string; block: number; time: string; safe: string; rules: string[]; details: string[];
  usd_at_risk: number; usd_moved: number; executed: boolean | null; source: string; label?: string;
};
export type TrackerDay = { safeTxs: number; allSafeExecutions: number; usdScanned: number; flaggedTxs: number; usdAtRisk: number; byRule: Record<string, number>;
  moduleTxs: number; moduleFlagged: number; moduleUsdMoved: number; moduleUsdAtRisk: number; moduleByRule: Record<string, number> };
export type TrackerFeed = {
  kind: "gorget-tracker-feed"; version: 1; servedAt: string;
  live: { startedAt: string; updatedAt: string; rounds: number; lastPublishOk: boolean } | null;
  chains: Record<string, { lastBlock: number; days: Record<string, TrackerDay>; live: { lastBlockTime: string | null; lagSec: number | null; lastScanAt: string; lastScanOk: boolean } | null }>;
  incidents: TrackerIncident[]; incidentsTotal: number;
  modules: Record<string, { withModules: number; unknown: number; latest: { safe: string; status: string; modules: string[]; more_than_10: boolean; checked_at: string }[] }>;
  notes: string[];
};
export type TrackerResult =
  | { mode: "live" | "delayed"; feed: TrackerFeed; fetchedAt: string }
  | { mode: "offline"; feed: TrackerFeed | null; fetchedAt: string }; // feed = last data this server received, if any

const LIVE_MAX_AGE_MS = 10 * 60_000; // the PC publishes every few minutes; older than this = "delayed"
const KEEP_LAST_MS = 24 * 3600_000; // show last received data while offline for at most a day

export function feedConfig(): { url: string; token: string } | null {
  const url = process.env.TRACKER_FEED_URL?.trim(), token = process.env.TRACKER_FEED_TOKEN?.trim();
  if (!url || !token) return null;
  try { const u = new URL(url); if (u.protocol !== "https:" && u.hostname !== "127.0.0.1") return null; } catch { return null; }
  return { url: url.replace(/\/+$/, ""), token };
}

const isFeed = (x: any): x is TrackerFeed => x?.kind === "gorget-tracker-feed" && x.version === 1 && Array.isArray(x.incidents) && !!x.chains && typeof x.chains === "object" && !!x.live;

// At most one feed call per server instance per minute; the API route adds a CDN cache on top.
let cache: { at: number; result: TrackerResult } | null = null;
let lastGood: { at: number; feed: TrackerFeed } | null = null;

export async function loadTracker(now = Date.now()): Promise<TrackerResult> {
  if (cache && now - cache.at < 60_000) return cache.result;
  const fetchedAt = new Date(now).toISOString();
  let result: TrackerResult | null = null;
  const cfg = feedConfig();
  if (cfg) {
    try {
      const r = await fetch(`${cfg.url}/v1/snapshot`, {
        headers: { authorization: `Bearer ${cfg.token}`, "ngrok-skip-browser-warning": "1", accept: "application/json" },
        signal: AbortSignal.timeout(8_000), cache: "no-store",
      });
      const body = r.ok ? await r.json() : null;
      if (isFeed(body)) {
        lastGood = { at: now, feed: body };
        result = { mode: now - Date.parse(body.live!.updatedAt) < LIVE_MAX_AGE_MS ? "live" : "delayed", feed: body, fetchedAt };
      }
    } catch { /* PC off, tunnel down or timeout */ }
  }
  if (!result) result = { mode: "offline", feed: lastGood && now - lastGood.at < KEEP_LAST_MS ? lastGood.feed : null, fetchedAt };
  cache = { at: now, result };
  return result;
}
