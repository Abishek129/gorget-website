// Step 46: pure logic for the Telegram alert bot (scripts/alerts.ts), kept here so it is tested without Telegram.
// Storage (subscriptions chat_id → chain, safe; seen incidents; outbox; confirmations) is in alerts-db.ts (SQLite, Step 47).
// AlertState/loadState remain only to import the Step 46 state.json once.

export type AlertChain = "base" | "ethereum";
export type Sub = { chatId: number; chain: AlertChain; safe: string /* lowercase 0x + 40 hex */; since: string };
export type Outgoing = { chatId: number; text: string; incidentId?: string; tries: number };
export type SubResult = "added" | "exists" | "limit";
// Step 46b: a one-time code from the website's link, so the page can show "✓ Subscribed". Kept 30 minutes.
export type Confirmation = { code: string; chain: AlertChain; safe: string; result: SubResult; at: string };
export type AlertState = { version: 1; initialized: boolean; subs: Sub[]; seen: string[]; outbox: Outgoing[]; confirmations: Confirmation[] };

export const MAX_SAFES_PER_CHAT = 5;
export const MAX_TRIES = 5;
export const CONFIRMATION_TTL_MS = 30 * 60_000;
export const CODE = /^[A-Za-z0-9]{16}$/;
export const CHAIN_LABEL: Record<AlertChain, string> = { base: "Base", ethereum: "Ethereum" };
const CHAIN_CODE: Record<string, AlertChain> = { b: "base", e: "ethereum" };
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export const emptyState = (): AlertState => ({ version: 1, initialized: false, subs: [], seen: [], outbox: [], confirmations: [] });

/** Reads a saved state; anything malformed is dropped rather than trusted. */
export function loadState(raw: any): AlertState {
  const s = emptyState();
  if (!raw || raw.version !== 1) return s;
  s.initialized = raw.initialized === true;
  for (const x of Array.isArray(raw.subs) ? raw.subs : []) {
    if (Number.isSafeInteger(x?.chatId) && (x.chain === "base" || x.chain === "ethereum") && ADDR.test(x.safe ?? ""))
      s.subs.push({ chatId: x.chatId, chain: x.chain, safe: x.safe.toLowerCase(), since: String(x.since ?? "") });
  }
  s.seen = (Array.isArray(raw.seen) ? raw.seen : []).filter((x: unknown) => typeof x === "string");
  for (const o of Array.isArray(raw.outbox) ? raw.outbox : []) {
    if (Number.isSafeInteger(o?.chatId) && typeof o.text === "string")
      s.outbox.push({ chatId: o.chatId, text: o.text, tries: Number(o.tries) || 0, ...(typeof o.incidentId === "string" ? { incidentId: o.incidentId } : {}) });
  }
  for (const c of Array.isArray(raw.confirmations) ? raw.confirmations : []) {
    if (CODE.test(c?.code ?? "") && (c.chain === "base" || c.chain === "ethereum") && ADDR.test(c.safe ?? "") && ["added", "exists", "limit"].includes(c.result) && typeof c.at === "string")
      s.confirmations.push({ code: c.code, chain: c.chain, safe: c.safe.toLowerCase(), result: c.result, at: c.at });
  }
  return s;
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** A pasted Safe address → lowercase, or null. Accepts surrounding spaces only. */
export function parseAddress(text: string): string | null {
  const t = text.trim();
  return ADDR.test(t) ? t.toLowerCase() : null;
}

/** The value the website puts after ?start= : "b_<40 hex>" (Base) or "e_<40 hex>" (Ethereum), optionally followed by
 *  "_<16-character code>" (Step 46b) so the website can confirm the sign-up. At most 59 characters (Telegram allows 64). */
export function parseStart(payload: string): { chain: AlertChain; safe: string; code?: string } | null {
  const m = /^([be])_([0-9a-fA-F]{40})(?:_([A-Za-z0-9]{16}))?$/.exec(payload.trim());
  return m ? { chain: CHAIN_CODE[m[1]!]!, safe: `0x${m[2]!.toLowerCase()}`, ...(m[3] ? { code: m[3] } : {}) } : null;
}

/** Same encoding for inline-button callbacks: "sub:b:0x…" (≤ 64 bytes, Telegram's limit). */
export const subCallback = (chain: AlertChain, safe: string) => `sub:${chain[0]}:${safe}`;
export function parseSubCallback(data: string): { chain: AlertChain; safe: string } | null {
  const m = /^sub:([be]):(0x[0-9a-fA-F]{40})$/.exec(data);
  return m ? { chain: CHAIN_CODE[m[1]!]!, safe: m[2]!.toLowerCase() } : null;
}

// Plain words for each rule, as in tracker/README.md.
export const RULE_TEXT: Record<string, string> = {
  R0: "Gas-refund fields set (the Safe may pay a refund to someone)",
  R2: "Delegatecall to a contract other than Safe's own batching contracts",
  R3: "The Safe's logic contract (slot 0) was changed",
  R4: "Owners or threshold changed",
  R5: "A module, guard or fallback handler changed",
  R10: "Token approval granted (someone else may move the Safe's tokens)",
  R14: "Unlimited token approval",
};

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export type LiveIncident = {
  id: string; chain: string; explorer: string; time: string; safe: string; safeFull?: string; rules: string[];
  usd_at_risk: number; executed: boolean | null; source: string; label?: string;
};

/** The message a subscriber gets. Plain text (no Markdown/HTML), so nothing in the data can change its formatting. */
export function formatAlert(x: LiveIncident): string {
  const chain = CHAIN_LABEL[x.chain as AlertChain] ?? x.chain;
  const lines = [
    `⚠️ Gorget flagged a transaction on your Safe ${x.safeFull ? shortAddr(x.safeFull) : x.safe} (${chain})`,
    "",
    ...x.rules.map((r) => `• ${r}: ${RULE_TEXT[r] ?? "rule broken"}`),
    "",
  ];
  if (x.source === "module") lines.push("Sent through a module: no owner signatures, a Safe guard never sees it.");
  if (x.label) lines.push(`Note: ${x.label}`);
  if (x.usd_at_risk > 0) lines.push(`Value at risk (rough): ${usd(x.usd_at_risk)}`);
  lines.push(`Executed: ${x.executed === true ? "yes" : x.executed === false ? "no (it failed)" : "unknown"}`);
  lines.push(`Time: ${x.time.replace("T", " ").replace(/\.\d+Z$|Z$/, " UTC")}`);
  lines.push(`Transaction: ${x.explorer}`);
  lines.push("", "A flag is not an accusation: it means Gorget would have required approval for this. /stop to unsubscribe.");
  return lines.join("\n");
}

/** What to do after a send attempt, from Telegram's HTTP status: done, drop the chat (it blocked the bot or is gone),
 *  or try again later (network, rate limit, server error) up to MAX_TRIES. */
export function sendOutcome(status: number | null, tries: number): "done" | "drop-chat" | "retry" | "give-up" {
  if (status === 200) return "done";
  if (status === 403) return "drop-chat";
  if (status === 400) return "give-up"; // the message itself is bad; retrying won't help
  return tries + 1 >= MAX_TRIES ? "give-up" : "retry";
}

export const HELP_TEXT = [
  "Gorget alerts: I message you when the Gorget tracker flags a risky transaction on your Safe (Base or Ethereum).",
  "",
  "• Paste a Safe address to watch it (up to 5).",
  "• /list – the Safes you watch",
  "• /stop 0x… – stop alerts for one Safe",
  "• /stopall – stop all alerts",
  "",
  "Only works while the Gorget tracker is running; alerts come a few minutes after the transaction.",
].join("\n");
