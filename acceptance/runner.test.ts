// Step 19: the demo runner end to end, every scenario, on free local chains ("public" cards on a local stand-in).
// Black-box over HTTP, exactly as the website will call it.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { localTarget, startInBackground, type Target } from "./runner/targets.js";
import { startRunner, type Runner } from "./runner/server.js";
import { SCENARIOS } from "./runner/scenarios.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "./lib/localnet.js";

let pub: Target, loc: Target, runner: Runner;
const bodies: string[] = [];
const RATE_MS = 1_000;

before(async () => {
  pub = await localTarget({ network: "local stand-in", resettable: false, chain: { real: 8965, sim: 8966 }, ports: { gorget: 8921, facilitator: 8922, merchant: 8923, evil: 8924 } });
  loc = await localTarget({ network: "local fork", resettable: true, chain: { real: 8975, sim: 8976 }, ports: { gorget: 8931, facilitator: 8932, merchant: 8933, evil: 8934 } });
  runner = await startRunner({ port: 8910, publicT: pub, localT: loc, rateLimitMs: RATE_MS });
}, { timeout: 600_000 });
after(async () => { await runner?.stop(); await pub?.stop(); await loc?.stop(); });

async function call(method: "GET" | "POST", path: string) {
  const r = await fetch(runner.url + path, { method, signal: AbortSignal.timeout(300_000) });
  const text = await r.text();
  bodies.push(text);
  return { status: r.status, body: JSON.parse(text) };
}
async function run(id: string) {
  await new Promise((r) => setTimeout(r, RATE_MS + 50));
  const r = await call("POST", `/api/scenarios/${id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { verdict: string; network: string; steps: any[] };
}
const rules = (s: any) => (s.rules ?? []).join("+");

describe("demo runner", () => {
  test("catalogue lists every scenario with where it runs", async () => {
    const r = await call("GET", "/api/scenarios");
    assert.equal(r.body.length, SCENARIOS.length);
    assert.ok(r.body.every((s: any) => s.id && s.title && s.attempt && s.expected && ["local stand-in", "local fork"].includes(s.network)));
  });

  test("state: treasury, agent, limits, Gorget health", async () => {
    const r = await call("GET", "/api/state");
    assert.equal(r.body.gorget.status, "ok");
    assert.equal(r.body.gorget.guardAttached, true);
    assert.equal(r.body.treasury.threshold, 2);
    assert.equal(r.body.treasury.owners.length, 3);
    assert.ok(Number(r.body.agent.usdc) > 0);
    assert.deepEqual(r.body.warnings, []);
  });

  test("rate limit: a second run within the limit is refused (429)", async () => {
    await new Promise((r) => setTimeout(r, RATE_MS + 50));
    const a = await call("POST", "/api/scenarios/unknown-recipient/run");
    const b = await call("POST", "/api/scenarios/unknown-recipient/run");
    assert.equal(a.status, 200);
    assert.equal(b.status, 429);
  });

  test("unknown scenario id → 404; arbitrary paths → 404", async () => {
    await new Promise((r) => setTimeout(r, RATE_MS + 50));
    assert.equal((await call("POST", "/api/scenarios/drain-everything/run")).status, 404);
    assert.equal((await call("GET", "/api/keys")).status, 404);
  });

  test("treasury cards on the 'public' target", async () => {
    let r = await run("normal-payment");
    assert.equal(r.steps[0].decision, "allow"); assert.equal(r.steps[0].onchain.status, "success");
    r = await run("payroll-batch");
    assert.equal(r.steps[0].decision, "allow"); assert.equal(r.steps[0].onchain.status, "success");
    r = await run("too-large");
    assert.equal(rules(r.steps[0]), "R7+R8"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    r = await run("unknown-recipient");
    assert.equal(rules(r.steps[0]), "R6"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    r = await run("bybit-replay");
    assert.equal(rules(r.steps[0]), "R2+R3"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    assert.equal(r.steps[0].simulation.configChanges.singleton, true);
    r = await run("take-over");
    assert.deepEqual(r.steps.map(rules), ["R5", "R4", "R5"]); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    r = await run("hidden-approval");
    assert.equal(rules(r.steps[0]), "R10"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    r = await run("hidden-timer");
    assert.equal(rules(r.steps[0]), "R11"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
  });

  test("agent cards on the 'public' target", async () => {
    let r = await run("agent-buys");
    assert.equal(r.steps[0].decision, "cosign"); assert.equal(r.steps[0].onchain.status, "success");
    assert.equal(r.steps[1].label, "Weather shop received"); assert.match(r.steps[1].note, /^0\.01 USDC/);
    r = await run("agent-pays-attacker");
    assert.equal(r.steps[0].decision, "refuse"); assert.ok(r.steps[0].rules.includes("AR3"));
    assert.equal(r.steps[1].label, "Attacker received"); assert.match(r.steps[1].note, /^0 USDC/);
    assert.match(r.steps[2].note, /^No\./);
    r = await run("agent-fake-price");
    assert.equal(rules(r.steps[0]), "AR4+AR7", "wrong price AND over the $5/day agent cap: every reason is reported");
    r = await run("agent-permit");
    assert.equal(rules(r.steps[0]), "AR1");
  });

  test("local-fork cards (clock jumps, Gorget stopped, bursts), each on a fresh fork", async () => {
    let r = await run("splitting");
    assert.equal(r.network, "local fork");
    assert.deepEqual(r.steps.map((s: any) => s.decision), [...Array(5).fill("allow"), ...Array(5).fill("block")]);
    assert.equal(rules(r.steps[5]), "R9");
    r = await run("splitting"); // the reset means a second visitor sees the same result
    assert.equal(r.steps.filter((s: any) => s.decision === "allow").length, 5);
    r = await run("daily-cap");
    assert.equal(rules(r.steps.at(-1)), "R8"); assert.equal(r.steps.at(-1).onchain.reason, "NotApproved");
    r = await run("emergency-exit");
    assert.match(r.verdict, /alarm raised; early removal refused \(NotApproved\); after 10 min: guard removed/);
    r = await run("gorget-down");
    assert.match(r.verdict, /refused on-chain \(NotApproved\)/);
    r = await run("fake-approvals");
    assert.match(r.verdict, /^4 of 4 refused on-chain \(NotApproved, NotApproved, ApprovalExpired, NotApproved\); stranger's approval rejected/);
    r = await run("agent-burst");
    assert.equal(r.verdict, "5 co-signed, 15 refused");
  });

  test("investor walkthrough cards (private fork)", async () => {
    let r = await run("wt-fake-price");
    assert.equal(r.network, "local fork");
    assert.equal(rules(r.steps[0]), "AR4"); assert.match(r.steps[1].note, /^0 USDC/);
    r = await run("wt-permit");
    assert.equal(rules(r.steps[0]), "AR1"); assert.match(r.steps[1].note, /^0 USDC/);
    r = await run("agent-stolen-key");
    assert.equal(r.steps[0].onchain.status, "reverted"); assert.match(r.steps[0].onchain.reason, /invalid signature/);
    assert.equal(r.steps[1].decision, "refuse"); assert.ok(r.steps[1].rules.includes("AR3"));
    assert.equal(r.steps[2].label, "Attacker received"); assert.match(r.steps[2].note, /^0 USDC/);
    assert.match(r.verdict, /^key alone: rejected on-chain \(.*invalid signature\); Gorget: refused/);
  });

  test("treasury walkthrough: without Gorget the Safe is really drained; with Gorget nothing moves", async () => {
    // Step 31. Without Gorget (private fork): guard removed via the timelocked exit, the Bybit tx executes, the attacker sweeps.
    let r = await run("wt-bybit-unguarded");
    assert.equal(r.network, "local fork");
    const note = (label: string) => r.steps.find((x: any) => x.label === label)?.note ?? "";
    assert.match(note("The Safe's slot 0 now points to the attacker's contract"), /slot 0 = DrainImpl/);
    assert.match(note("Attacker took"), /^1,000,000 USDC \+ 10 ETH/);
    assert.match(note("Safe left with"), /^0 USDC \+ 0 ETH/);
    assert.match(r.verdict, /^without Gorget: Safe drained \(1,000,000 USDC \+ 10 ETH taken\)$/);
    // With Gorget: the same transaction is blocked, refused on-chain when forced, and the Safe keeps its money.
    r = await run("wt-bybit-gorget");
    assert.equal(rules(r.steps[0]), "R2+R3"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    assert.match(r.steps[1].note, /^unchanged: /);
    r = await run("wt-hidden-approval");
    assert.equal(rules(r.steps[0]), "R10"); assert.equal(r.steps[0].onchain.reason, "NotApproved");
    assert.equal(r.steps[1].label, "Attacker can spend"); assert.match(r.steps[1].note, /^0 USDC/);
    r = await run("wt-normal-payment");
    assert.equal(r.steps[0].decision, "allow"); assert.equal(r.steps[0].onchain.status, "success");
    assert.equal(r.steps[1].label, "Designer received"); assert.match(r.steps[1].note, /^100 USDC/);
    r = await run("wt-gorget-down");
    assert.match(r.verdict, /^Gorget unreachable → payment refused on-chain/);
    assert.match(r.steps.at(-1).note, /^0 USDC/);
  });

  test("live speed measurement: 20 real decisions on the private copy, rate-limited like a run", async () => {
    // Step 32: numbers come from Gorget's own latencyMs.decision, never from the page.
    await new Promise((r) => setTimeout(r, RATE_MS + 50));
    const r = await call("POST", "/api/speed");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.n, 20);
    assert.equal(r.body.network, "local fork");
    assert.ok(r.body.medianMs > 0 && r.body.p95Ms >= r.body.medianMs && r.body.maxMs >= r.body.p95Ms);
    assert.equal((await call("POST", "/api/speed")).status, 429, "same per-visitor limit as runs");
  });

  test("walkthrough cards are in their own group (not on the main demo page)", async () => {
    const r = await call("GET", "/api/scenarios");
    const wt = r.body.filter((s: any) => s.id.startsWith("wt-") || s.id === "agent-stolen-key");
    assert.equal(wt.length, 8);
    assert.ok(wt.every((s: any) => s.group === "walkthrough"));
  });

  test("ready: all checks pass when everything is up", async () => {
    const r = await call("GET", "/api/ready");
    assert.equal(r.body.ready, true, JSON.stringify(r.body));
    assert.equal(r.body.publicChain, true, JSON.stringify(r.body));
    assert.equal(r.body.checks.length, 5);
  });

  test("fallback: public Gorget down → walkthrough public card reruns on the private fork", async () => {
    await pub.stopGorget!();
    try {
      const ready = await call("GET", "/api/ready");
      assert.equal(ready.body.ready, true); assert.equal(ready.body.publicChain, false);
      const r = await run("agent-pays-attacker");
      assert.match(r.network, /^local fork \(public chain unavailable: /);
      assert.equal(r.steps[0].decision, "refuse"); assert.ok(r.steps[0].rules.includes("AR3"));
      // The fork's snapshot clock is minutes old by now: the honest payment must still be paid (clock sync, not AR5).
      const b = await run("agent-buys");
      assert.match(b.network, /^local fork \(public chain unavailable: /);
      assert.equal(b.steps[0].decision, "cosign", JSON.stringify(b.steps[0].reasons)); assert.equal(b.steps[0].onchain.status, "success");
    } finally {
      await pub.startGorget!();
    }
  });

  test("public Gorget still starting: fallback cards use the fork, other public cards refuse, ready/state say starting", async () => {
    const real = pub.gorgetStatus;
    pub.gorgetStatus = () => ({ state: "starting", sinceMs: Date.now() - 120_000, detail: "reading the last 24 h of history from the chain" });
    try {
      const ready = await call("GET", "/api/ready");
      assert.equal(ready.body.ready, true); assert.equal(ready.body.publicChain, false);
      assert.match(ready.body.checks.find((c: any) => c.name.endsWith("Gorget") && !c.name.startsWith("private")).detail, /^still starting \(2 min so far\)/);
      const st = await call("GET", "/api/state");
      assert.equal(st.body.gorget.status, "starting");
      const r = await run("agent-buys");
      assert.equal(r.network, "local fork (public chain unavailable: Gorget still starting)");
      assert.equal(r.steps[0].decision, "cosign");
      await new Promise((w) => setTimeout(w, RATE_MS + 50));
      const n = await call("POST", "/api/scenarios/normal-payment/run");
      assert.equal(n.status, 500);
      assert.match(n.body.error, /^Gorget on the public chain is still starting/);
    } finally {
      pub.gorgetStatus = real;
    }
  });

  test("background start: a Gorget that fails to start stays 'starting' and is retried (fail closed)", async () => {
    const g = startInBackground({ SAFE_ADDRESS: "not-an-address" }, 8939, { waitMs: 5_000, retryMs: 100 });
    try {
      await new Promise((w) => setTimeout(w, 3_000));
      const s = g.status();
      assert.equal(s.state, "starting");
      assert.match(s.detail, /^attempt \d+ failed/);
      assert.ok(Number(s.detail.match(/^attempt (\d+)/)![1]) >= 2, "retried");
      assert.equal((await fetch(g.url() + "/health").catch(() => null)), null, "nothing answers while starting");
    } finally {
      await g.stop();
    }
  });

  test("history cache: a restart resumes from the saved history with the same totals; a damaged cache is ignored", async () => {
    const totals = async () => {
      const l = await fetch(`${pub.gorgetUrl()}/ledger`).then((r) => r.json());
      const h = await fetch(`${pub.gorgetUrl()}/health`).then((r) => r.json());
      return { spent: l.spent24hUsd, txHour: l.txCountLastHour, agent: h.agent.executed24hUsd };
    };
    const before = await totals();
    assert.notEqual(before.spent, "$0.00", "earlier cards spent something today");
    assert.notEqual(before.agent, "$0.00", "the agent paid earlier");

    await pub.stopGorget!(); await pub.startGorget!();
    const out = pub.gorgetOutput!().join("\n");
    assert.match(out, /ledger: resuming from saved history/);
    assert.match(out, /agent: resuming from saved history/);
    assert.deepEqual(await totals(), before);

    const cache = join(REPO, "acceptance", "data-runner", "local-stand-in", "history", "ledger-cache.json");
    assert.ok(existsSync(cache));
    writeFileSync(cache, "{\"binding\":"); // damaged
    await pub.stopGorget!(); await pub.startGorget!();
    assert.match(pub.gorgetOutput!().join("\n"), /ledger: saved history not used \(damaged/);
    assert.deepEqual(await totals(), before, "full re-read gives the same totals");
  });

  test("long quiet gap (laptop asleep / quiet night): Gorget keeps answering and catches up by itself", async () => {
    // Step 28. Before: history was only read when a request came in, so the first request after an 8 h gap read
    // ~1,440 log ranges while holding the lock and nothing answered for ~5 min. Now a background keeper reads it in
    // small turns: requests answer within seconds (blocked while behind), and the gap closes with no request at all.
    const rpc = (method: string, params: unknown[]) => pub.real.request({ method: method as never, params: params as never }) as Promise<any>;
    const health = async () => {
      const t0 = Date.now();
      const h = await fetch(`${pub.gorgetUrl()}/health`, { signal: AbortSignal.timeout(60_000) }).then((r) => r.json());
      return { h, ms: Date.now() - t0 };
    };
    // 60,000 empty blocks, 1 s apart (~17 h of chain time). Slow for Anvil, so a plain request with a long timeout.
    const mined = await fetch(pub.rpcUrl, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(600_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: ["0xea60", "0x1"] }),
    }).then((r) => r.json());
    assert.ok(!mined.error, JSON.stringify(mined.error));
    const gapEnd = Number(await rpc("eth_blockNumber", []));
    const first = await health();
    assert.ok(first.ms < 10_000, `health answered in ${first.ms} ms during the catch-up`);
    if (first.h.status !== "ok") assert.match(first.h.error, /catching up on history: \d+ blocks to go/, "fail closed with a clear reason");
    // No requests now: the keeper alone must close the gap.
    const deadline = Date.now() + 120_000;
    let synced = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      synced = Number(JSON.parse(readFileSync(join(REPO, "acceptance", "data-runner", "local-stand-in", "history", "ledger-cache.json"), "utf8")).syncedBlock);
      if (synced >= gapEnd) break;
    }
    assert.ok(synced >= gapEnd, `the keeper saved history up to block ${synced} (gap ended at ${gapEnd}) without any request`);
    const after = await health();
    assert.equal(after.h.status, "ok");
    assert.ok(after.ms < 10_000);
  });

  test("total caps on real-chain runs (all visitors): public cards refused, walkthrough falls back, private cards run", async () => {
    // Step 27. A second runner on the same targets with tiny caps (2 per hour, 3 per day).
    const capped = await startRunner({ port: 8911, publicT: pub, localT: loc, rateLimitMs: 0, publicRuns: { perHour: 2, perDay: 3 } });
    try {
      const go = async (id: string) => {
        const r = await fetch(`${capped.url}/api/scenarios/${id}/run`, { method: "POST", signal: AbortSignal.timeout(300_000) });
        const text = await r.text(); bodies.push(text);
        return { status: r.status, body: JSON.parse(text) };
      };
      assert.equal((await go("unknown-recipient")).status, 200);
      assert.equal((await go("unknown-recipient")).status, 200);
      const refused = await go("unknown-recipient");
      assert.equal(refused.status, 503);
      assert.match(refused.body.error, /public demo has reached its limit/);
      const fb = await go("agent-pays-attacker");
      assert.equal(fb.status, 200);
      assert.match(fb.body.network, /^local fork \(public chain unavailable: public demo limit reached\)/);
      assert.equal((await go("wt-permit")).status, 200, "private-copy cards are not capped");
      const st = await fetch(`${capped.url}/api/state`).then((r) => r.json());
      assert.deepEqual(st.publicRuns, { lastHour: 2, perHour: 2, lastDay: 2, perDay: 3 }, "refused and fallback runs are not counted");
      assert.equal(st.treasury.rules.maxTxPerHour, 60, "the stand-in keeps its own limit; the real Sepolia Safe uses 15");
    } finally {
      await capped.stop();
    }
  });

  test("activity log keeps the last 20 runs", async () => {
    const r = await call("GET", "/api/activity");
    assert.equal(r.body.length, 20);
    assert.ok(r.body.every((a: any) => a.verdict && a.title));
  });

  test("no private key ever appears in a runner response", () => {
    for (const t of [pub, loc]) {
      for (const k of [t.agentKey]) assert.ok(!bodies.some((b) => b.toLowerCase().includes(k.toLowerCase().slice(2))));
    }
    assert.ok(!bodies.some((b) => /0x[0-9a-fA-F]{64}"?\s*[,}]/.test(b) && /privateKey|PRIVATE_KEY/i.test(b)));
  });
});
