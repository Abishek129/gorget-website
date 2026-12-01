// Step 19: the demo runner end to end, every scenario, on free local chains ("public" cards on a local stand-in).
// Black-box over HTTP, exactly as the website will call it.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { localTarget, type Target } from "./runner/targets.js";
import { startRunner, type Runner } from "./runner/server.js";
import { SCENARIOS } from "./runner/scenarios.js";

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
    r = await run("agent-pays-attacker");
    assert.equal(r.steps[0].decision, "refuse"); assert.ok(r.steps[0].rules.includes("AR3"));
    assert.match(r.steps[1].note, /^No\./);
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
