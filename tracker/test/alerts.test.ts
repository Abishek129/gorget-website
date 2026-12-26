// Step 46: Telegram alert logic (no Telegram involved) and the publish step dropping the private full address.
// Step 47: storage tests run on an in-memory SQLite database (AlertsDb(":memory:")).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIRMATION_TTL_MS, formatAlert, loadState, MAX_SAFES_PER_CHAT, parseAddress, parseStart, parseSubCallback,
  sendOutcome, subCallback, type LiveIncident,
} from "../src/alerts-core.ts";
import { AlertsDb } from "../src/alerts-db.ts";

const mem = () => new AlertsDb(":memory:");

const A = "0x" + "ab".repeat(20), B = "0x" + "cd".repeat(20);
const inc = (o: Partial<LiveIncident>): LiveIncident => ({
  id: "base:0x1:1", chain: "base", explorer: "https://basescan.org/tx/0x1", time: "2026-12-22T10:00:00.000Z", safe: "0xabab…abab",
  safeFull: A, rules: ["R4"], usd_at_risk: 1234.5, executed: true, source: "event", ...o,
});

test("parseStart: b_/e_ + 40 hex only, lowercased", () => {
  assert.deepEqual(parseStart(`b_${"AB".repeat(20)}`), { chain: "base", safe: A });
  assert.deepEqual(parseStart(`e_${"cd".repeat(20)}`), { chain: "ethereum", safe: B });
  assert.equal(parseStart(`x_${"ab".repeat(20)}`), null);
  assert.equal(parseStart(`b_${"ab".repeat(19)}`), null);
  assert.equal(parseStart(`b_0x${"ab".repeat(20)}`), null);
  assert.equal(parseStart(""), null);
  assert.ok(`b_${"ab".repeat(20)}`.length <= 64); // Telegram's limit for the start value
});

test("parseAddress and callbacks", () => {
  assert.equal(parseAddress(`  ${A.toUpperCase().replace("0X", "0x")} `), A);
  assert.equal(parseAddress("0x123"), null);
  assert.equal(parseAddress(`${A} extra`), null);
  const cb = subCallback("ethereum", A);
  assert.ok(Buffer.byteLength(cb) <= 64);
  assert.deepEqual(parseSubCallback(cb), { chain: "ethereum", safe: A });
  assert.equal(parseSubCallback("sub:x:" + A), null);
});

test("addSub / removeSubs: per-chat table, duplicates, limit", () => {
  const d = mem();
  assert.equal(d.addSub(1, "base", A), "added");
  assert.equal(d.addSub(1, "base", A), "exists");
  assert.equal(d.addSub(1, "ethereum", A), "added"); // same address, other chain = separate row
  assert.equal(d.addSub(2, "base", A), "added");
  for (let i = 0; i < MAX_SAFES_PER_CHAT - 2; i++) assert.equal(d.addSub(1, "base", "0x" + String(i).padStart(40, "0")), "added");
  assert.equal(d.addSub(1, "base", B), "limit");
  assert.equal(d.removeSubs(1, A), 2); // both chains
  assert.equal(d.removeSubs(1, null), MAX_SAFES_PER_CHAT - 2);
  assert.equal(d.countSubs(), 1);
  assert.equal(d.subsOf(2)[0]!.chatId, 2);
});

test("processIncidents: first run sends nothing, then only new matching incidents, once", () => {
  const d = mem();
  d.addSub(7, "base", A);
  assert.equal(d.initialized, false);
  assert.deepEqual(d.processIncidents([inc({ id: "old" })]), []); // first run: existing incidents are only marked seen
  assert.equal(d.initialized, true);
  const out = d.processIncidents([inc({ id: "old" }), inc({ id: "new" }), inc({ id: "other-safe", safeFull: B }), inc({ id: "other-chain", chain: "ethereum" }), inc({ id: "no-full", safeFull: undefined })]);
  assert.deepEqual(out.map((o) => [o.chatId, o.incidentId]), [[7, "new"]]);
  assert.equal(d.outboxSize(), 1);
  assert.deepEqual(d.processIncidents([inc({ id: "new" })]), []); // no duplicate
});

test("processIncidents: matching ignores address case; two chats both get it", () => {
  const d = mem();
  d.processIncidents([]);
  d.addSub(1, "base", A); d.addSub(2, "base", A);
  const out = d.processIncidents([inc({ id: "x", safeFull: "0x" + "AB".repeat(20) })]);
  assert.deepEqual(out.map((o) => o.chatId).sort(), [1, 2]);
});

test("outbox: oldest first, tries counted, delete; /stopall drops a chat's unsent alerts", () => {
  const d = mem();
  d.processIncidents([]);
  d.addSub(1, "base", A); d.addSub(2, "base", A);
  d.processIncidents([inc({ id: "a" }), inc({ id: "b" })]);
  assert.equal(d.outboxSize(), 4);
  const first = d.nextOutbox()!;
  assert.equal(first.incidentId, "a");
  d.bumpTries(first.id);
  assert.equal(d.nextOutbox()!.tries, 1);
  d.deleteOutbox(first.id);
  assert.equal(d.outboxSize(), 3);
  d.removeSubs(1, null);
  assert.ok(d.outboxSize() < 3 && d.outboxSize() > 0);
  assert.ok(![...Array(d.outboxSize())].some(() => { const o = d.nextOutbox()!; d.deleteOutbox(o.id); return o.chatId === 1; }));
});

test("data survives closing and reopening the database file", () => {
  const f = join(mkdtempSync(join(tmpdir(), "gorget-db-")), "alerts.db");
  const d1 = new AlertsDb(f);
  d1.processIncidents([inc({ id: "old" })]);
  d1.addSub(5, "ethereum", B);
  d1.close();
  const d2 = new AlertsDb(f);
  assert.equal(d2.initialized, true);
  assert.deepEqual(d2.subsOf(5).map((x) => [x.chain, x.safe]), [["ethereum", B]]);
  assert.deepEqual(d2.processIncidents([inc({ id: "old" })]), []); // still remembered as seen
  d2.close();
});

test("importState: a Step 46 state.json moves into the database", () => {
  const d = mem();
  d.importState(loadState({ version: 1, initialized: true, seen: ["s1"], outbox: [{ chatId: 3, text: "hi", tries: 2 }],
    subs: [{ chatId: 3, chain: "base", safe: A, since: "2026-12-22T00:00:00.000Z" }], confirmations: [] }));
  assert.equal(d.initialized, true);
  assert.equal(d.subsOf(3).length, 1);
  assert.equal(d.nextOutbox()!.tries, 2);
  assert.deepEqual(d.processIncidents([inc({ id: "s1" })]), []);
});

test("formatAlert: plain words, link, disclaimer", () => {
  const t = formatAlert(inc({ rules: ["R4", "R99"], source: "module", label: "official Safe upgrade" }));
  assert.match(t, /0xabab…abab \(Base\)/);
  assert.match(t, /R4: Owners or threshold changed/);
  assert.match(t, /R99: rule broken/);
  assert.match(t, /module/);
  assert.match(t, /\$1,235/);
  assert.match(t, /Executed: yes/);
  assert.match(t, /2026-12-22 10:00:00 UTC/);
  assert.match(t, /https:\/\/basescan\.org\/tx\/0x1/);
  assert.match(t, /not an accusation/);
});

test("sendOutcome: 200 done, 403 drop, 400 give up, others retry until MAX_TRIES", () => {
  assert.equal(sendOutcome(200, 0), "done");
  assert.equal(sendOutcome(403, 0), "drop-chat");
  assert.equal(sendOutcome(400, 0), "give-up");
  assert.equal(sendOutcome(null, 0), "retry");
  assert.equal(sendOutcome(500, 3), "retry");
  assert.equal(sendOutcome(500, 4), "give-up");
});

test("loadState: drops malformed entries", () => {
  const s = loadState({ version: 1, initialized: true, seen: ["a", 3], outbox: [{ chatId: 1, text: "x" }, { chatId: "no" }],
    subs: [{ chatId: 1, chain: "base", safe: A.toUpperCase().replace("0X", "0x") }, { chatId: 1, chain: "solana", safe: A }, { chatId: 1.5, chain: "base", safe: A }] });
  assert.equal(s.initialized, true);
  assert.deepEqual(s.subs.map((x) => x.safe), [A]);
  assert.deepEqual(s.seen, ["a"]);
  assert.equal(s.outbox.length, 1);
  assert.equal(loadState(null).initialized, false);
});

test("publish.ts never copies the private full address (safeFull)", () => {
  const from = mkdtempSync(join(tmpdir(), "gorget-pub-from-")), to = mkdtempSync(join(tmpdir(), "gorget-pub-to-"));
  writeFileSync(join(from, "incidents.json"), JSON.stringify([{
    id: "base:0x" + "1".repeat(64) + ":1", chain: "base", txHash: "0x" + "1".repeat(64), explorer: "https://basescan.org/tx/0x" + "1".repeat(64),
    block: 1, time: "2026-12-22T10:00:00.000Z", safe: "0xabab…abab", safeFull: A, rules: ["R4"], details: ["R4: owner added"],
    usd_at_risk: 0, usd_moved: 0, executed: true, source: "event",
  }]));
  writeFileSync(join(from, "stats.json"), JSON.stringify({ chains: { base: { lastBlock: 1, days: {} } }, notes: [] }));
  execFileSync(process.execPath, ["--import", "tsx", join(import.meta.dirname, "..", "scripts", "publish.ts"), "--from", from, "--to", to], { stdio: "pipe" });
  const out = readFileSync(join(to, "incidents.json"), "utf8");
  assert.ok(!out.includes("safeFull"));
  assert.ok(!out.toLowerCase().includes(A.slice(2)));
});

// ---- Step 46b: "✓ Subscribed" on the website ----
const CODE16 = "Ab3dEf6hIj9kLm2n";

test("parseStart: optional 16-character code, total within Telegram's 64", () => {
  const p = `b_${"ab".repeat(20)}_${CODE16}`;
  assert.ok(p.length <= 64);
  assert.deepEqual(parseStart(p), { chain: "base", safe: A, code: CODE16 });
  assert.deepEqual(parseStart(`b_${"ab".repeat(20)}`), { chain: "base", safe: A }); // old links still work
  assert.equal(parseStart(`b_${"ab".repeat(20)}_short`), null);
  assert.equal(parseStart(`b_${"ab".repeat(20)}_${CODE16}-`), null);
});

test("confirmations: single use, short address only, expire after 30 minutes", () => {
  const d = mem(), t0 = Date.parse("2026-12-23T10:00:00Z");
  assert.deepEqual(d.confirmationStatus(CODE16, t0), { found: false });
  d.recordConfirmation(CODE16, "base", A, "added", t0);
  d.recordConfirmation(CODE16, "ethereum", B, "limit", t0); // a second Start with the same code doesn't overwrite
  const st = d.confirmationStatus(CODE16, t0);
  assert.deepEqual(st, { found: true, status: "added", chain: "base", safe: "0xabab…abab" });
  assert.ok(!JSON.stringify(st).includes(A.slice(2, 20))); // no full address
  assert.deepEqual(d.confirmationStatus("x".repeat(16), t0), { found: false });
  assert.deepEqual(d.confirmationStatus("bad", t0), { found: false });
  const later = t0 + CONFIRMATION_TTL_MS + 1;
  assert.deepEqual(d.confirmationStatus(CODE16, later), { found: false });
  d.recordConfirmation("Zz".repeat(8), "base", A, "exists", later); // recording prunes expired codes
  assert.equal(Number((d.db.prepare("SELECT count(*) AS n FROM confirmations").get() as any).n), 1);
});

test("feed /v1/alerts/status: token required, answers yes/no without the chat ID", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gorget-feed-"));
  const d = new AlertsDb(join(dir, "alerts.db"));
  d.addSub(987654321, "base", A);
  d.recordConfirmation(CODE16, "base", A, "added"); // the bot keeps the database open while the feed reads it
  const token = "t".repeat(40), port = 18000 + Math.floor(Math.random() * 1000);
  const feed = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "..", "scripts", "feed.ts"), "--pub", dir, "--alerts", join(dir, "alerts.db")],
    { env: { ...process.env, TRACKER_FEED_TOKEN: token, TRACKER_FEED_PORT: String(port) }, stdio: "pipe" });
  try {
    await new Promise<void>((ok, bad) => { feed.stdout!.on("data", (d) => /serving/.test(String(d)) && ok()); feed.on("exit", () => bad(new Error("feed exited"))); });
    const get = (code: string, auth = true) => fetch(`http://127.0.0.1:${port}/v1/alerts/status?code=${code}`, { headers: auth ? { authorization: `Bearer ${token}` } : {} });
    assert.equal((await get(CODE16, false)).status, 401);
    assert.equal((await get("bad")).status, 400);
    const yes = await (await get(CODE16)).text();
    assert.deepEqual(JSON.parse(yes), { kind: "gorget-alert-status", found: true, status: "added", chain: "base", safe: "0xabab…abab" });
    assert.ok(!yes.includes("987654321"));
    assert.deepEqual(JSON.parse(await (await get("Q".repeat(16))).text()), { kind: "gorget-alert-status", found: false });
  } finally { feed.kill(); d.close(); }
});
