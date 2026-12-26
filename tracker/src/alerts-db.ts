// Step 47: the Telegram bot's storage, in SQLite (node:sqlite, built into Node ≥ 22.13; no package, no server).
// One file, e.g. data/alerts/alerts.db. WAL mode: the feed can read while the bot writes. Every change is its own
// transaction, so a crash or power cut never leaves half-written data.
// The subscription table maps a Telegram chat ID to the Safes it watches: chat_id → (chain, safe). No phone numbers.
import { DatabaseSync } from "node:sqlite";
import {
  CODE, CONFIRMATION_TTL_MS, formatAlert, MAX_SAFES_PER_CHAT, shortAddr,
  type AlertChain, type AlertState, type LiveIncident, type Outgoing, type Sub, type SubResult,
} from "./alerts-core.ts";

const SEEN_KEEP_MS = 40 * 86_400_000; // incidents leave the tracker's file after 30 days; keep their ids a bit longer

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (
  chat_id INTEGER NOT NULL, chain TEXT NOT NULL CHECK (chain IN ('base','ethereum')),
  safe TEXT NOT NULL CHECK (length(safe) = 42), created_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, chain, safe)
);
CREATE INDEX IF NOT EXISTS subscriptions_by_safe ON subscriptions (chain, safe);
CREATE TABLE IF NOT EXISTS seen_incidents (id TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, text TEXT NOT NULL,
  incident_id TEXT, tries INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS confirmations (
  code TEXT PRIMARY KEY, chain TEXT NOT NULL, safe TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('added','exists','limit')), at INTEGER NOT NULL
);
`;

export type OutboxRow = Outgoing & { id: number };

export class AlertsDb {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA);
  }

  close() { this.db.close(); }

  /** Runs fn inside one transaction: all of it is saved, or none of it. */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  private meta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  private setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  get initialized(): boolean { return this.meta("initialized") === "1"; }

  // ---- subscriptions ----
  subsOf(chatId: number): Sub[] {
    return (this.db.prepare("SELECT chat_id, chain, safe, created_at FROM subscriptions WHERE chat_id = ? ORDER BY created_at").all(chatId) as any[])
      .map((r) => ({ chatId: Number(r.chat_id), chain: r.chain, safe: r.safe, since: r.created_at }));
  }
  countSubs(): number { return Number((this.db.prepare("SELECT count(*) AS n FROM subscriptions").get() as any).n); }

  addSub(chatId: number, chain: AlertChain, safe: string, now = new Date()): SubResult {
    return this.tx(() => {
      if (this.db.prepare("SELECT 1 FROM subscriptions WHERE chat_id = ? AND chain = ? AND safe = ?").get(chatId, chain, safe)) return "exists";
      const n = Number((this.db.prepare("SELECT count(*) AS n FROM subscriptions WHERE chat_id = ?").get(chatId) as any).n);
      if (n >= MAX_SAFES_PER_CHAT) return "limit";
      this.db.prepare("INSERT INTO subscriptions (chat_id, chain, safe, created_at) VALUES (?, ?, ?, ?)").run(chatId, chain, safe, now.toISOString());
      return "added";
    });
  }

  /** Removes one Safe (on every chain) or, with safe = null, everything for this chat (and its unsent alerts). */
  removeSubs(chatId: number, safe: string | null): number {
    return this.tx(() => {
      if (safe !== null) return Number(this.db.prepare("DELETE FROM subscriptions WHERE chat_id = ? AND safe = ?").run(chatId, safe).changes);
      this.db.prepare("DELETE FROM outbox WHERE chat_id = ?").run(chatId);
      return Number(this.db.prepare("DELETE FROM subscriptions WHERE chat_id = ?").run(chatId).changes);
    });
  }

  // ---- incidents → outbox ----
  /** One check of the tracker's incidents. First run: every existing incident is only marked as seen (no flood of old
   *  alerts). After that, each incident not seen before is queued for every chat watching that Safe on that chain.
   *  Incidents without a full address (written before Step 46) are never matched. Returns the messages queued. */
  processIncidents(incidents: LiveIncident[], now = Date.now()): Outgoing[] {
    return this.tx(() => {
      const first = !this.initialized;
      const isSeen = this.db.prepare("SELECT 1 FROM seen_incidents WHERE id = ?");
      const markSeen = this.db.prepare("INSERT OR IGNORE INTO seen_incidents (id, seen_at) VALUES (?, ?)");
      const watchers = this.db.prepare("SELECT DISTINCT chat_id FROM subscriptions WHERE chain = ? AND safe = ?");
      const queue = this.db.prepare("INSERT INTO outbox (chat_id, text, incident_id, created_at) VALUES (?, ?, ?, ?)");
      const queued: Outgoing[] = [];
      for (const x of incidents) {
        if (typeof x?.id !== "string" || isSeen.get(x.id)) continue;
        markSeen.run(x.id, now);
        if (first || !x.safeFull) continue;
        const text = formatAlert(x);
        for (const r of watchers.all(x.chain, x.safeFull.toLowerCase()) as any[]) {
          queue.run(Number(r.chat_id), text, x.id, now);
          queued.push({ chatId: Number(r.chat_id), text, incidentId: x.id, tries: 0 });
        }
      }
      this.db.prepare("DELETE FROM seen_incidents WHERE seen_at < ?").run(now - SEEN_KEEP_MS);
      if (first) this.setMeta("initialized", "1");
      return queued;
    });
  }

  nextOutbox(): OutboxRow | undefined {
    const r = this.db.prepare("SELECT id, chat_id, text, incident_id, tries FROM outbox ORDER BY id LIMIT 1").get() as any;
    return r ? { id: Number(r.id), chatId: Number(r.chat_id), text: r.text, tries: Number(r.tries), ...(r.incident_id ? { incidentId: r.incident_id } : {}) } : undefined;
  }
  outboxSize(): number { return Number((this.db.prepare("SELECT count(*) AS n FROM outbox").get() as any).n); }
  deleteOutbox(id: number) { this.db.prepare("DELETE FROM outbox WHERE id = ?").run(id); }
  bumpTries(id: number) { this.db.prepare("UPDATE outbox SET tries = tries + 1 WHERE id = ?").run(id); }

  // ---- confirmations (Step 46b: "✓ Subscribed" on the website) ----
  /** The first Start with a code wins (a code is single-use); codes older than 30 minutes are forgotten. */
  recordConfirmation(code: string, chain: AlertChain, safe: string, result: SubResult, now = Date.now()) {
    this.pruneConfirmations(now);
    if (!CODE.test(code)) return;
    this.db.prepare("INSERT OR IGNORE INTO confirmations (code, chain, safe, result, at) VALUES (?, ?, ?, ?, ?)").run(code, chain, safe, result, now);
  }
  pruneConfirmations(now = Date.now()) {
    this.db.prepare("DELETE FROM confirmations WHERE at <= ?").run(now - CONFIRMATION_TTL_MS);
  }
  /** What the website may learn: whether Start was pressed, the result, the chain and the SHORT address. Never the chat ID. */
  confirmationStatus(code: string, now = Date.now()): { found: false } | { found: true; status: SubResult; chain: AlertChain; safe: string } {
    if (!CODE.test(code)) return { found: false };
    const r = this.db.prepare("SELECT chain, safe, result FROM confirmations WHERE code = ? AND at > ?").get(code, now - CONFIRMATION_TTL_MS) as any;
    return r ? { found: true, status: r.result, chain: r.chain, safe: shortAddr(r.safe) } : { found: false };
  }

  // ---- one-time import of the Step 46 state.json ----
  importState(s: AlertState) {
    this.tx(() => {
      const sub = this.db.prepare("INSERT OR IGNORE INTO subscriptions (chat_id, chain, safe, created_at) VALUES (?, ?, ?, ?)");
      for (const x of s.subs) sub.run(x.chatId, x.chain, x.safe, x.since || new Date().toISOString());
      const seen = this.db.prepare("INSERT OR IGNORE INTO seen_incidents (id, seen_at) VALUES (?, ?)");
      for (const id of s.seen) seen.run(id, Date.now());
      const out = this.db.prepare("INSERT INTO outbox (chat_id, text, incident_id, tries, created_at) VALUES (?, ?, ?, ?, ?)");
      for (const o of s.outbox) out.run(o.chatId, o.text, o.incidentId ?? null, o.tries, Date.now());
      const conf = this.db.prepare("INSERT OR IGNORE INTO confirmations (code, chain, safe, result, at) VALUES (?, ?, ?, ?, ?)");
      for (const c of s.confirmations) conf.run(c.code, c.chain, c.safe, c.result, Date.parse(c.at));
      if (s.initialized) this.setMeta("initialized", "1");
    });
  }
}
