// Step 46: Telegram alert bot for the live tracker. Step 47: storage in SQLite (data/alerts/alerts.db).
// usage: tsx scripts/alerts.ts [--live data/pc-live] [--state data/alerts]
// People subscribe through the website: it opens t.me/<bot>?start=b_<address>_<code> and they press Start. Telegram then
// tells this bot their chat ID together with the Safe address; we save that pair (chat_id → chain, safe). No phone numbers.
// Every 30 s it reads the live tracker's incidents and messages each chat watching a flagged Safe.
// Long polling (getUpdates): no public URL or webhook needed. Read-only towards the chain: no keys, no transactions.
// Needs TELEGRAM_BOT_TOKEN in tracker/.env (git-ignored). The token is never printed.
// Only ONE copy may run per bot token: two copies steal each other's messages (Telegram answers 409; logged loudly).
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  CHAIN_LABEL, HELP_TEXT, loadState, MAX_SAFES_PER_CHAT, parseAddress, parseStart, parseSubCallback, sendOutcome, shortAddr,
  subCallback, type AlertChain,
} from "../src/alerts-core.ts";
import { AlertsDb } from "../src/alerts-db.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const root = join(import.meta.dirname, "..");
try { process.loadEnvFile(join(root, ".env")); } catch { /* checked below */ }
const LIVE = arg("live", join(root, "data", "pc-live"));
const STATE_DIR = arg("state", join(root, "data", "alerts"));
const DB_FILE = join(STATE_DIR, "alerts.db");
const OLD_STATE_FILE = join(STATE_DIR, "state.json"); // Step 46 format, imported once
const TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(TOKEN)) { console.error("alerts bot not started: TELEGRAM_BOT_TOKEN missing or malformed (add it to tracker/.env)"); process.exit(1); }

// Tests only: a local fake Telegram server. Anything but 127.0.0.1 is refused, so the token only ever goes to Telegram.
const API = process.env.TELEGRAM_API_BASE?.trim() || "https://api.telegram.org";
if (API !== "https://api.telegram.org" && !/^http:\/\/127\.0\.0\.1:\d+$/.test(API)) { console.error("alerts bot not started: TELEGRAM_API_BASE may only point to 127.0.0.1 (tests)"); process.exit(1); }
const CHECK_EVERY_MS = Number(process.env.ALERTS_CHECK_MS) > 0 ? Number(process.env.ALERTS_CHECK_MS) : 30_000;
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m: string) => console.log(`[${stamp()}] ${m.split(TOKEN).join("<token>")}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Clean stop: Ctrl+C / SIGTERM aborts the open Telegram request at once, then the loop ends and the database is closed.
let stopping = false;
const stopper = new AbortController();
const stop = () => { if (!stopping) log("stopping…"); stopping = true; stopper.abort(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// ---- storage ----
mkdirSync(STATE_DIR, { recursive: true });
let db: AlertsDb;
try { db = new AlertsDb(DB_FILE); } catch (e: any) { console.error(`alerts bot not started: can't open ${DB_FILE} (${String(e?.message ?? e).slice(0, 120)})`); process.exit(1); }
if (existsSync(OLD_STATE_FILE)) {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(OLD_STATE_FILE, "utf8")); } catch { console.error(`alerts bot not started: ${OLD_STATE_FILE} is unreadable; fix or move it`); process.exit(1); }
  const s = loadState(raw);
  db.importState(s);
  renameSync(OLD_STATE_FILE, `${OLD_STATE_FILE}.imported`);
  log(`imported ${s.subs.length} subscription(s) from state.json into alerts.db (old file kept as state.json.imported)`);
}

// ---- Telegram Bot API (plain fetch) ----
async function api(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<{ status: number | null; json: any }> {
  try {
    const r = await fetch(`${API}/bot${TOKEN}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), stopper.signal]),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  } catch { return { status: null, json: null }; } // network error, timeout or stop; the error text is never logged (it holds the URL)
}

let lastSendAt = 0;
async function send(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<number | null> {
  const wait = lastSendAt + 50 - Date.now(); // ≤ 20 messages/s overall
  if (wait > 0) await sleep(wait);
  lastSendAt = Date.now();
  const { status, json } = await api("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  if (status === 429) await sleep(1000 * (Number(json?.parameters?.retry_after) || 5));
  return status;
}
const reply = (chatId: number, text: string, extra: Record<string, unknown> = {}) => send(chatId, text, extra);

// ---- commands ----
function subscribe(chatId: number, chain: AlertChain, safe: string, code?: string): string {
  const r = db.addSub(chatId, chain, safe);
  if (code) db.recordConfirmation(code, chain, safe, r); // Step 46b: lets the website show "✓ Subscribed"
  if (r === "exists") return `You already get alerts for ${shortAddr(safe)} on ${CHAIN_LABEL[chain]}.`;
  if (r === "limit") return `You can watch at most ${MAX_SAFES_PER_CHAT} Safes. Send /list, then /stop 0x… to make room.`;
  log(`subscription added (${db.subsOf(chatId).length} for this chat, ${db.countSubs()} total)`);
  return `✅ You'll get alerts for ${shortAddr(safe)} on ${CHAIN_LABEL[chain]}.\nI'll message you when the Gorget tracker flags a risky transaction on it. /list shows your Safes, /stop stops alerts.`;
}

function listText(chatId: number): string {
  const mine = db.subsOf(chatId);
  if (!mine.length) return "You don't watch any Safe yet. Paste a Safe address to start.";
  return ["Your Safes:", ...mine.map((s) => `• ${s.safe} (${CHAIN_LABEL[s.chain]})`)].join("\n");
}

async function onMessage(msg: any) {
  const chatId = msg?.chat?.id;
  const text: string = typeof msg?.text === "string" ? msg.text.trim() : "";
  if (!Number.isSafeInteger(chatId) || msg.chat.type !== "private" || !text) return; // private chats only
  const [cmdRaw, ...rest] = text.split(/\s+/);
  const cmd = cmdRaw!.toLowerCase().replace(/@.*$/, "");
  const argText = rest.join(" ");

  if (cmd === "/start") {
    const p = parseStart(argText);
    if (p) return reply(chatId, subscribe(chatId, p.chain, p.safe, p.code));
    return reply(chatId, HELP_TEXT);
  }
  if (cmd === "/help") return reply(chatId, HELP_TEXT);
  if (cmd === "/list") return reply(chatId, listText(chatId));
  if (cmd === "/stopall") {
    const n = db.removeSubs(chatId, null);
    return reply(chatId, n ? `Stopped all alerts (${n} Safe${n > 1 ? "s" : ""}).` : "You had no alerts.");
  }
  if (cmd === "/stop") {
    const mine = db.subsOf(chatId);
    const safe = argText ? parseAddress(argText) : mine.length === 1 ? mine[0]!.safe : null;
    if (argText && !safe) return reply(chatId, "That isn't a Safe address. Use /stop 0x… (40 hex characters) or /stopall.");
    if (!safe) return reply(chatId, mine.length ? `${listText(chatId)}\n\nSend /stop 0x… for one Safe, or /stopall.` : "You had no alerts.");
    const n = db.removeSubs(chatId, safe);
    return reply(chatId, n ? `Stopped alerts for ${shortAddr(safe)}.` : `You weren't watching ${shortAddr(safe)}.`);
  }
  const safe = parseAddress(text);
  if (safe) {
    return reply(chatId, `Which network is ${shortAddr(safe)} on?`, {
      reply_markup: { inline_keyboard: [[{ text: "Base", callback_data: subCallback("base", safe) }, { text: "Ethereum", callback_data: subCallback("ethereum", safe) }]] },
    });
  }
  return reply(chatId, "I didn't understand that. Paste a Safe address (0x…), or send /help.");
}

async function onCallback(cb: any) {
  const chatId = cb?.message?.chat?.id;
  await api("answerCallbackQuery", { callback_query_id: cb?.id });
  const p = parseSubCallback(String(cb?.data ?? ""));
  if (Number.isSafeInteger(chatId) && cb.message.chat.type === "private" && p) await reply(chatId, subscribe(chatId, p.chain, p.safe));
}

// ---- alert delivery ----
function checkIncidents() {
  let incidents: unknown;
  try { incidents = JSON.parse(readFileSync(join(LIVE, "incidents.json"), "utf8")); } catch { return; } // tracker not started yet
  if (!Array.isArray(incidents)) return;
  const first = !db.initialized;
  db.pruneConfirmations();
  const queued = db.processIncidents(incidents);
  if (first) log(`first run: ${incidents.length} existing incidents marked as seen (no old alerts sent)`);
  if (queued.length) log(`${queued.length} alert(s) queued`);
}

async function flushOutbox() {
  const lastPerChat = new Map<number, number>();
  for (let o = db.nextOutbox(); o && !stopping; o = db.nextOutbox()) {
    const since = Date.now() - (lastPerChat.get(o.chatId) ?? 0);
    if (since < 1000) await sleep(1000 - since); // ≤ 1 message/s per chat
    const status = await send(o.chatId, o.text);
    if (stopping && status === null) return; // aborted by the stop; the alert stays queued for next time
    lastPerChat.set(o.chatId, Date.now());
    const what = sendOutcome(status, o.tries);
    if (what === "retry") { db.bumpTries(o.id); log(`alert send failed (status ${status ?? "network"}); will retry`); return; }
    db.deleteOutbox(o.id);
    if (what === "drop-chat") { db.removeSubs(o.chatId, null); log("a chat blocked the bot; its subscriptions were removed"); }
    if (what === "give-up") log(`alert dropped after status ${status ?? "network"}`);
  }
}

// ---- main loop ----
async function main() {
  const me = await api("getMe", {});
  if (me.status !== 200 || !me.json?.ok) { console.error(`alerts bot not started: Telegram rejected the token or is unreachable (status ${me.status ?? "network"})`); process.exit(1); }
  await api("setMyCommands", { commands: [
    { command: "list", description: "Safes you watch" }, { command: "stop", description: "Stop alerts for a Safe" },
    { command: "stopall", description: "Stop all alerts" }, { command: "help", description: "How it works" },
  ] });
  log(`alerts bot @${me.json.result.username} running: ${db.countSubs()} subscription(s), ${db.outboxSize()} queued; database ${DB_FILE}; reading ${LIVE}`);

  let offset = 0, lastCheck = 0, lastConflictLog = 0;
  while (!stopping) {
    if (Date.now() - lastCheck >= CHECK_EVERY_MS) {
      lastCheck = Date.now();
      try { checkIncidents(); await flushOutbox(); } catch (e: any) { log(`alert check failed: ${String(e?.message ?? e).slice(0, 200)}`); }
    }
    if (stopping) break;
    const upd = await api("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, 35_000);
    if (upd.status === 409) {
      if (Date.now() - lastConflictLog > 60_000) {
        lastConflictLog = Date.now();
        log("!!! ANOTHER COPY OF THIS BOT IS RUNNING (Telegram 409). Messages are being split between them. Stop the other copy.");
      }
      await sleep(5000); continue;
    }
    if (upd.status !== 200 || !upd.json?.ok) { if (!stopping) await sleep(5000); continue; }
    for (const u of upd.json.result as any[]) {
      offset = Math.max(offset, Number(u.update_id) + 1);
      try { if (u.message) await onMessage(u.message); else if (u.callback_query) await onCallback(u.callback_query); }
      catch (e: any) { log(`update failed: ${String(e?.message ?? e).slice(0, 200)}`); }
    }
  }
  db.close();
  log("alerts bot stopped");
}

main().catch((e) => { console.error(`alerts bot failed: ${String(e?.message ?? e).split(TOKEN).join("<token>")}`); try { db.close(); } catch { /* already closed */ } process.exit(1); });
