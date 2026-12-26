// Step 42: live tracker helpers and the feed's snapshot (public fields only, secret guard, token check).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSnapshot, feedTokenProblem, FEED_MAX_INCIDENTS, idleSeconds, looksSecret, tokenOk, type LiveChain } from "../src/live-core.ts";

const ch = (o: Partial<LiveChain>): LiveChain => ({ lastBlock: 1, lastBlockTime: null, lagSec: 10, lastScanAt: "", lastScanOk: true, failuresInARow: 0, ...o });

test("idleSeconds: no wait while behind, short pause at the tip, back-off on failures", () => {
  assert.equal(idleSeconds({}), 0);
  assert.equal(idleSeconds({ base: ch({ lagSec: 900 }), ethereum: ch({ lagSec: 20 }) }), 0);
  assert.equal(idleSeconds({ base: ch({ lagSec: null }) }), 0);
  assert.equal(idleSeconds({ base: ch({ lagSec: 40 }), ethereum: ch({ lagSec: 100 }) }), 30);
  assert.equal(idleSeconds({ base: ch({ failuresInARow: 1 }) }), 15);
  assert.equal(idleSeconds({ base: ch({ failuresInARow: 3 }) }), 60);
  assert.equal(idleSeconds({ base: ch({ failuresInARow: 50 }) }), 300);
});

test("tokenOk: exact bearer token only", () => {
  const t = "x".repeat(40);
  assert.equal(tokenOk(`Bearer ${t}`, t), true);
  assert.equal(tokenOk(`Bearer ${t}y`, t), false);
  assert.equal(tokenOk(t, t), false);
  assert.equal(tokenOk(undefined, t), false);
  assert.equal(tokenOk("Bearer ", t), false);
  assert.equal(tokenOk(`Bearer ${t}`, ""), false);
});

test("feedTokenProblem: required, long, printable", () => {
  assert.match(feedTokenProblem(undefined)!, /not set/);
  assert.match(feedTokenProblem("short")!, /32/);
  assert.match(feedTokenProblem("a b".repeat(20))!, /printable/);
  assert.equal(feedTokenProblem("A".repeat(43)), null);
});

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const inc = (n: number) => ({ id: `base:${H(n)}:1`, chain: "base", tx_hash: H(n), explorer: `https://basescan.org/tx/${H(n)}`, block: 100 - n, time: "2026-12-14T00:00:00.000Z",
  safe: "0x1234…abcd", rules: ["R10"], details: ["R10: spending permission on 0xA0b8…eB48 to 0xBBBB…FFCb"], usd_at_risk: 5, usd_moved: 1, executed: true, source: "event", secretField: "nope" });
const files = () => ({
  live: { startedAt: "2026-12-14T00:00:00Z", updatedAt: "2026-12-14T01:00:00Z", rounds: 3, lastPublishOk: true, chains: { base: { lastBlock: 99, lastBlockTime: "2026-12-14T00:59:00Z", lagSec: 60, lastScanAt: "x", lastScanOk: true, failuresInARow: 0, extra: "nope" } } },
  stats: { last7Days: { safeTxs: 5 }, modulesLast7Days: { moduleTxs: 2 }, notes: ["n"], chains: { base: { lastBlock: 99, days: { "2026-12-13": { safeTxs: 5, usdScanned: 10, byRule: { R10: 1 }, hidden: "nope" }, "2026-11-01": { safeTxs: 1 } } } } },
  incidents: Array.from({ length: 150 }, (_, i) => inc(i)),
  modules: { chains: { base: [{ safe: "0x1234…abcd", status: "ok", modules: ["0x75cf…aaaa"], more_than_10: false, checked_at: "t", recent_module_txs: [H(1)] }, { safe: "0x9999…abcd", status: "unknown", modules: [] }] } },
});

test("buildSnapshot: public fields only, newest 100 incidents, last 7 days", () => {
  const s = buildSnapshot(files(), new Date("2026-12-14T01:00:00Z"));
  assert.equal(s.incidents.length, FEED_MAX_INCIDENTS);
  assert.equal(s.incidentsTotal, 150);
  const text = JSON.stringify(s);
  assert.ok(!text.includes("nope"), "unknown fields must not pass through");
  assert.ok(!text.includes("recent_module_txs"));
  assert.deepEqual(Object.keys(s.chains.base.days), ["2026-12-13"]);
  assert.equal(s.chains.base.live.lagSec, 60);
  assert.deepEqual({ withModules: s.modules.base.withModules, unknown: s.modules.base.unknown }, { withModules: 1, unknown: 1 });
  assert.equal(looksSecret(text), false, "a normal snapshot must not trip the secret guard");
});

test("buildSnapshot: skipped block ranges are passed through and explained first in the notes (Step 43)", () => {
  const f = files();
  (f.stats.chains.base as any).gaps = [{ fromBlock: 10, toBlock: 20, fromTime: "2026-12-14T16:36:16.000Z", toTime: "2026-12-16T18:22:26.000Z", reason: "tracker PC offline", extra: "nope" }];
  const s = buildSnapshot(f, new Date("2026-12-14T01:00:00Z"));
  assert.deepEqual(s.chains.base.gaps, [{ fromBlock: 10, toBlock: 20, fromTime: "2026-12-14T16:36:16.000Z", toTime: "2026-12-16T18:22:26.000Z", reason: "tracker PC offline" }]);
  assert.match(s.notes[0]!, /^Not scanned: Base blocks 10–20 \(2026-12-14T16:36:16\.000Z to 2026-12-16T18:22:26\.000Z\)\. Reason: tracker PC offline\./);
  assert.equal(s.notes[1], "n");
  assert.ok(!JSON.stringify(s).includes("nope"));
  assert.deepEqual(buildSnapshot(files(), new Date("2026-12-14T01:00:00Z")).chains.base.gaps, [], "no gaps → empty list");
});

test("buildSnapshot: fails closed on unpublished data", () => {
  assert.throws(() => buildSnapshot({ ...files(), stats: null }));
  const f = files(); f.incidents[0]!.safe = "0x1234567890123456789012345678901234567890";
  assert.throws(() => buildSnapshot(f), /published form/);
});

test("looksSecret: keys and key-bearing URLs", () => {
  assert.equal(looksSecret('{"u":"https://eth-mainnet.g.alchemy.com/v2/abc"}'), true);
  assert.equal(looksSecret('{"k":"alch_xyz"}'), true);
  assert.equal(looksSecret(`{"k":"${"ab".repeat(32)}"}`), false, "no 0x prefix: not matched by the hex rule");
  assert.equal(looksSecret(`{"k":"0x${"ab".repeat(32)}"}`), true, "a bare 32-byte hex value");
  assert.equal(looksSecret(`{"tx_hash":"0x${"ab".repeat(32)}"}`), false);
  assert.equal(looksSecret('{"x":"https://a.b/?apikey=1"}'), true);
  assert.equal(looksSecret('{"x":"hello"}', ["supersecretvalue"]), false);
  assert.equal(looksSecret('{"x":"supersecretvalue"}', ["supersecretvalue"]), true);
});
