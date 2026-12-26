// Step 42: read-only feed of the live tracker's public results, for the Vercel site (reached through ngrok).
// usage: tsx scripts/feed.ts [--pub data/pc-published]
// Listens on 127.0.0.1 only (ngrok connects to it locally). Every request needs "Authorization: Bearer <TRACKER_FEED_TOKEN>"
// (tracker/.env, git-ignored), so strangers who find the ngrok address can't read it or use up ngrok's free 1 GB.
//   GET /healthz     → {"ok":true}, NO token, no data (Step 48: Railway's health check)
//   GET /v1/health   → { ok, servedAt, updatedAt }   (small; for the start script and the site's status check)
//   GET /v1/snapshot → the whole page's data (gzip, ETag; 304 when nothing changed)
//   GET /v1/alerts/status?code=… → Step 46b: did the visitor with this one-time code press Start in the bot?
//                      { found, status, chain, safe (short) }; never the Telegram chat ID
// Fails closed: missing token → refuses to start; unreadable files or anything that looks like a secret → 503.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { buildSnapshot, feedTokenProblem, looksSecret, tokenOk } from "../src/live-core.ts";
import { CODE } from "../src/alerts-core.ts";
import { AlertsDb } from "../src/alerts-db.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const root = join(import.meta.dirname, "..");
try { process.loadEnvFile(join(root, ".env")); } catch { /* checked below */ }
const PUB = arg("pub", join(root, "data", "pc-published"));
const ALERTS_DB = arg("alerts", join(root, "data", "alerts", "alerts.db"));
// Step 47: the bot's SQLite database, opened once the bot has created it. WAL mode: reading never blocks the bot.
// The feed only ever SELECTs confirmations from it.
let alertsDb: AlertsDb | null = null;
const getAlertsDb = () => (alertsDb ??= existsSync(ALERTS_DB) ? new AlertsDb(ALERTS_DB) : null);
// Step 48: on the PC the feed listens on 127.0.0.1 only (ngrok connects locally). On Railway, run-all.ts --public sets
// FEED_HOST=0.0.0.0 and Railway's PORT is used; Railway's HTTPS address then forwards to it. The token is required either way.
const HOST = process.env.FEED_HOST?.trim() || "127.0.0.1";
const PORT = Number(process.env.TRACKER_FEED_PORT || process.env.PORT || 8820);
const TOKEN = process.env.TRACKER_FEED_TOKEN ?? "";
const problem = feedTokenProblem(TOKEN);
if (problem) { console.error(`feed not started: ${problem} (add it to tracker/.env)`); process.exit(1); }

const MAX_PER_MINUTE = 60; // all callers together; the site caches, so it needs about 1 per minute
let windowStart = Date.now(), inWindow = 0;
// Step 46b: the sign-up page asks every few seconds while a visitor waits, so status calls have their own, larger budget
// and can never lock out the tracker page.
const STATUS_MAX_PER_MINUTE = 600;
let statusWindowStart = Date.now(), statusInWindow = 0;

const read = (f: string, required = true) => {
  try { return JSON.parse(readFileSync(join(PUB, f), "utf8")); } catch (e) { if (required) throw e; return null; }
};

const server = createServer((req, res) => {
  const send = (status: number, body: string, extra: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
    res.end(body);
  };
  if (req.method !== "GET") return send(405, '{"error":"GET only"}');
  if (req.url === "/healthz") return send(200, '{"ok":true}'); // before the token check on purpose: says nothing but "running"
  if (!tokenOk(req.headers.authorization, TOKEN)) return send(401, '{"error":"unauthorized"}');
  const [path, query] = (req.url ?? "").split("?") as [string, string | undefined];
  if (path === "/v1/alerts/status") {
    if (Date.now() - statusWindowStart > 60_000) { statusWindowStart = Date.now(); statusInWindow = 0; }
    if (++statusInWindow > STATUS_MAX_PER_MINUTE) return send(429, '{"error":"too many requests"}', { "retry-after": "60" });
    const code = new URLSearchParams(query ?? "").get("code") ?? "";
    if (!CODE.test(code)) return send(400, '{"error":"bad code"}');
    let answer: object = { found: false }; // bot not started yet: nothing confirmed
    try { answer = getAlertsDb()?.confirmationStatus(code) ?? answer; } catch { return send(503, '{"error":"unavailable"}'); }
    return send(200, JSON.stringify({ kind: "gorget-alert-status", ...answer }));
  }
  // Counted after the token check, so strangers hammering the address can't lock the site out.
  if (Date.now() - windowStart > 60_000) { windowStart = Date.now(); inWindow = 0; }
  if (++inWindow > MAX_PER_MINUTE) return send(429, '{"error":"too many requests"}', { "retry-after": "60" });
  try {
    if (path === "/v1/health") {
      const live = read("live.json", false);
      return send(200, JSON.stringify({ ok: true, servedAt: new Date().toISOString(), updatedAt: live?.updatedAt ?? null }));
    }
    if (path !== "/v1/snapshot") return send(404, '{"error":"not found"}');
    const snap = buildSnapshot({ live: read("live.json", false), stats: read("stats.json"), incidents: read("incidents.json"), modules: read("modules.json", false) });
    const body = JSON.stringify(snap);
    if (looksSecret(body, [TOKEN, process.env.ALCHEMY_API_KEY])) { console.error(`[feed] refused: snapshot looks like it contains a secret`); return send(503, '{"error":"unavailable"}'); }
    // ETag from the data without servedAt, so an unchanged snapshot answers 304 and costs almost no bandwidth.
    const etag = `"${createHash("sha256").update(JSON.stringify({ ...snap, servedAt: "" })).digest("hex").slice(0, 32)}"`;
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, { etag, "cache-control": "no-store" }); return res.end(); }
    const gz = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", etag, ...(gz ? { "content-encoding": "gzip" } : {}) });
    res.end(gz ? gzipSync(body) : body);
  } catch {
    send(503, '{"error":"tracker data not available yet"}'); // no internal details to the caller
  }
});
server.listen(PORT, HOST, () => console.log(`[feed] serving ${PUB} on http://${HOST}:${PORT} (token required)`));
