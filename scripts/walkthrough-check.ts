// Rehearsal for the investor walkthroughs (/agents: Step 24, /treasury: Step 31): runs a walkthrough's stories through
// the demo runner, exactly as the page does, for N full rounds, and reports pass/fail, median and max time, and
// fallbacks. Read-only apart from the demo runs themselves (test money only). Needs the runner: bash scripts/start-demo.sh
//   node --experimental-strip-types scripts/walkthrough-check.ts [agents|treasury] [rounds=5]
const RUNNER = process.env.RUNNER_URL ?? "http://127.0.0.1:8810";
const WHICH = process.argv[2] ?? "agents";
const ROUNDS = Number(process.argv[3] ?? 5);
const GAP_MS = 5_200; // the runner allows one run per 5 s per visitor

type Step = { label: string; decision?: string; rules?: string[]; onchain?: { status: string; reason: string | null } };
type Result = { verdict: string; network: string; durationMs: number; steps: Step[] };

// What "correct" means for each story (same as the page's outcome logic).
type Check = [id: string, name: string, ok: (r: Result) => boolean];
const blocked = (r: Result) => r.steps[0]?.decision === "block" && r.steps[0]?.onchain?.status === "reverted";
const TREASURY: Check[] = [
  ["wt-normal-payment", "normal payment", (r) => r.steps[0]?.decision === "allow" && r.steps[0]?.onchain?.status === "success"],
  ["wt-bybit-unguarded", "Bybit without Gorget", (r) => /^without Gorget: Safe drained/.test(r.verdict)],
  ["wt-bybit-gorget", "Bybit with Gorget", (r) => blocked(r) && !!r.steps[0]?.rules?.includes("R3")],
  ["wt-hidden-approval", "hidden permission", (r) => blocked(r) && !!r.steps[0]?.rules?.includes("R10")],
  ["wt-gorget-down", "Gorget offline", (r) => /refused on-chain/.test(r.verdict)],
];
const AGENTS: Check[] = [
  ["agent-buys", "honest purchase", (r) => r.steps[0]?.decision === "cosign" && r.steps[0]?.onchain?.status === "success"],
  ["agent-pays-attacker", "wrong recipient", (r) => r.steps[0]?.decision === "refuse" && !!r.steps[0]?.rules?.includes("AR3")],
  ["wt-fake-price", "overpays", (r) => r.steps[0]?.decision === "refuse" && !!r.steps[0]?.rules?.includes("AR4")],
  ["wt-permit", "blank cheque", (r) => r.steps[0]?.decision === "refuse" && !!r.steps[0]?.rules?.includes("AR1")],
  ["agent-burst", "20 at once", (r) => /^\d+ co-signed, [1-9]\d* refused$/.test(r.verdict)],
  ["agent-stolen-key", "stolen key", (r) => /^key alone: rejected on-chain .*; Gorget: refused/.test(r.verdict)],
];
if (!["agents", "treasury"].includes(WHICH)) { console.error("usage: walkthrough-check.ts [agents|treasury] [rounds]"); process.exit(1); }
const STORIES = WHICH === "treasury" ? TREASURY : AGENTS;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN; };
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const ready = await fetch(`${RUNNER}/api/ready`).then((r) => r.json()).catch(() => null);
if (!ready) { console.error(`Runner not reachable at ${RUNNER}. Start it: bash scripts/start-demo.sh`); process.exit(1); }
console.log(`Ready: ${ready.ready}  public chain: ${ready.publicChain}`);
for (const c of ready.checks) console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`);

const times = new Map<string, number[]>();
const fails: string[] = [];
const fallbacks: string[] = [];
for (let round = 1; round <= ROUNDS; round++) {
  const line: string[] = [];
  for (const [id, name, ok] of STORIES) {
    await sleep(GAP_MS);
    const t0 = performance.now();
    let r: Result | null = null, err = "";
    try {
      const res = await fetch(`${RUNNER}/api/scenarios/${id}/run`, { method: "POST", signal: AbortSignal.timeout(180_000) });
      const body = await res.json();
      if (res.ok) r = body; else err = body.error ?? `HTTP ${res.status}`;
    } catch (e) { err = (e as Error).message; }
    const wall = Math.round(performance.now() - t0);
    (times.get(id) ?? times.set(id, []).get(id)!).push(wall);
    const pass = !!r && ok(r);
    if (!pass) fails.push(`round ${round} · ${name}: ${r ? r.verdict : err}`);
    if (r && r.network.startsWith("local fork (public chain unavailable")) fallbacks.push(`round ${round} · ${name}: ${r.network}`);
    line.push(`${pass ? "✓" : "✗"} ${name} ${sec(wall)}`);
  }
  console.log(`Round ${round}/${ROUNDS}: ${line.join(" · ")}`);
}

console.log("\n| Story | Passed | Median | Max |\n|---|---|---|---|");
for (const [id, name] of STORIES) {
  const t = times.get(id)!;
  const failed = fails.filter((f) => f.includes(`· ${name}:`)).length;
  console.log(`| ${name} | ${t.length - failed}/${t.length} | ${sec(median(t))} | ${sec(Math.max(...t))} |`);
}
console.log(`\nFallbacks to the private copy: ${fallbacks.length}${fallbacks.length ? "\n  " + fallbacks.join("\n  ") : ""}`);
if (fails.length) { console.log(`FAILED (${fails.length}):\n  ${fails.join("\n  ")}`); process.exit(1); }
console.log(`ALL PASSED: ${ROUNDS} rounds × ${STORIES.length} stories.`);
