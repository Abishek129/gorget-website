// The demo runner's HTTP API (what the website calls). Keys never leave this process; responses contain only
// public data (addresses, decisions, reasons, tx hashes, explorer links).
//   GET  /api/scenarios            catalogue
//   POST /api/scenarios/:id/run    run one (rate-limited: 1 run per 5 s per visitor; runs on the real chain are also
//                                  capped for all visitors together, Step 27: 60 per hour, 300 per day)
//   GET  /api/state                treasury, agent wallet, limits, Gorget health, banners, low-funds warnings
//   GET  /api/activity             last 20 runs
//   GET  /api/ready                walkthrough pre-flight (chains, Gorget, funds), read-only
//   POST /api/speed                Gorget's decision time, measured live: 20 decisions on the private copy (Step 32)
import { createServer, type IncomingMessage, type Server } from "node:http";
import { formatEther, parseAbi, type Address } from "viem";
import { get } from "../lib/server.js";
import { SCENARIOS, measureSpeed, type RunResult, type Step } from "./scenarios.js";
import type { Target } from "./targets.js";

const RATE_LIMIT_MS = 5_000;
// Step 27: total runs on the REAL chain, all visitors together, so nobody can use up the test ETH / USDC.
const PUBLIC_RUNS = { perHour: 60, perDay: 300 };
const PUBLIC_CAP_MSG = "The public demo has reached its limit for now; try again later. Cards on the private chain copy still work.";
const FALLBACK_AFTER_MS = 20_000; // walkthrough: public card slower than this → rerun on the private fork
const STARTING_MSG = "Gorget on the public chain is still starting (it reads the last 24 h of history first, about 10 minutes). Nothing can be approved until then; try again in a few minutes.";
const starting = (t: Target) => t.gorgetStatus?.().state === "starting";
const minutesSince = (ms: number) => `${Math.max(0, Math.round((Date.now() - ms) / 60_000))} min`;
const withTimeout =<T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000} s`)), ms).unref())]);
const LOW_ETH_WEI = 20_000_000_000_000n; // 0.00002 test ETH ≈ 10 transactions
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

export type Runner = { url: string; stop(): Promise<void> };

export async function startRunner(o: {
  port: number; publicT: Target; localT: Target; allowedOrigin?: string; rateLimitMs?: number;
  publicRuns?: { perHour: number; perDay: number };
}): Promise<Runner> {
  const rateLimitMs = o.rateLimitMs ?? RATE_LIMIT_MS;
  const caps = o.publicRuns ?? PUBLIC_RUNS;
  const publicRunTimes: number[] = []; // start times of runs on the real chain, last 24 h
  const publicUsage = () => {
    const now = Date.now();
    while (publicRunTimes.length && publicRunTimes[0]! <= now - 86_400_000) publicRunTimes.shift();
    const lastHour = publicRunTimes.filter((t) => t > now - 3_600_000).length;
    return { lastHour, perHour: caps.perHour, lastDay: publicRunTimes.length, perDay: caps.perDay, full: lastHour >= caps.perHour || publicRunTimes.length >= caps.perDay };
  };
  const activity: { at: string; id: string; title: string; network: string; verdict: string; decisionMs: number | null }[] = [];
  const lastRun = new Map<string, number>();
  const queues: Record<"public" | "local", Promise<unknown>> = { public: Promise.resolve(), local: Promise.resolve() };
  const enqueue = <T>(where: "public" | "local", f: () => Promise<T>): Promise<T> => {
    const p = queues[where].then(f);
    queues[where] = p.catch(() => undefined);
    return p;
  };

  async function lowFunds(t: Target): Promise<string[]> {
    const warn: string[] = [];
    const eth = async (a: Address) => t.real.getBalance({ address: a });
    for (const [name, a] of [["owner 1", t.who.owner1], ["Gorget approver", t.who.approver], ["facilitator", t.who.facilitator]] as const) {
      if ((await eth(a)) < LOW_ETH_WEI) warn.push(`${name} is low on test ETH`);
    }
    if ((await t.real.readContract({ address: t.circleUsdc, abi: erc20, functionName: "balanceOf", args: [t.agentWallet] })) < 50_000n) warn.push("agent wallet is low on test USDC");
    return warn;
  }

  /** Public walkthrough cards: if the public chain errors, lacks funds or is too slow, run on the private fork instead. */
  async function run(id: string): Promise<RunResult> {
    const s = SCENARIOS.find((x) => x.id === id)!;
    if (!(s.fallback && s.where === "public")) return runOn(s.where, s);
    if (starting(o.publicT)) return onFork(s, "Gorget still starting");
    if (publicUsage().full) return onFork(s, "public demo limit reached");
    let timer: NodeJS.Timeout | undefined;
    const limit = s.fallbackAfterMs ?? FALLBACK_AFTER_MS;
    const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`no answer within ${limit / 1000} s`)), limit); });
    let why: string;
    try {
      const r = await Promise.race([runOn("public", s), timeout]);
      if (!r.verdict.startsWith("Gorget unavailable")) return r;
      why = "Gorget on the public chain is unavailable";
    } catch (e) {
      why = (e as Error).message.split("\n")[0]!;
    } finally {
      clearTimeout(timer);
    }
    return onFork(s, why);
  }

  async function onFork(s: (typeof SCENARIOS)[number], why: string): Promise<RunResult> {
    const r = await runOn("local", s);
    r.network = `local fork (public chain unavailable: ${why})`;
    const a = activity.find((x) => x.at === r.at && x.id === r.id);
    if (a) a.network = r.network;
    return r;
  }

  async function runOn(where: "public" | "local", s: (typeof SCENARIOS)[number]): Promise<RunResult> {
    const t = where === "public" ? o.publicT : o.localT;
    if (where === "public") {
      if (publicUsage().full) throw new Error(PUBLIC_CAP_MSG); // checked again here: the cap holds on every path
      publicRunTimes.push(Date.now());
    }
    return enqueue(where, async () => {
      if (where === "public") {
        if (starting(t)) throw new Error(STARTING_MSG);
        const low = await lowFunds(t);
        if (low.length) throw new Error(`Not run: ${low.join("; ")}. Top up from the faucet first.`);
      }
      if (t.reset) await t.reset(); // local fork: clean state for every visitor
      if (t.syncClock) await t.syncClock(); // local chains: chain clock = computer clock (see targets.ts)
      const started = performance.now();
      const steps: Step[] = [];
      const verdict = await s.run(t, steps);
      const result: RunResult = { id: s.id, title: s.title, network: t.network, verdict, steps, at: new Date().toISOString(), durationMs: Math.round(performance.now() - started) };
      const firstDecision = steps.find((x) => x.latencyMs?.decision !== undefined)?.latencyMs?.decision ?? null;
      activity.unshift({ at: result.at, id: s.id, title: s.title, network: t.network, verdict, decisionMs: firstDecision });
      activity.splice(20);
      return result;
    });
  }

  async function state() {
    const t = o.publicT;
    const bal = (token: Address, who: Address) => t.real.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] });
    const h = await get(t.gorgetUrl(), "/health");
    const l = await get(t.gorgetUrl(), "/ledger");
    const health = h.unreachable ? null : (h as { body: any }).body;
    const ledger = l.unreachable ? null : (l as { body: any }).body;
    const [safeMusdc, safeUsdc, safeEth, walletUsdc] = await Promise.all([
      bal(t.mockUsdc, t.safe), bal(t.circleUsdc, t.safe), t.real.getBalance({ address: t.safe }), bal(t.circleUsdc, t.agentWallet),
    ]);
    const p = t.policy;
    return {
      network: t.network,
      gorget: starting(t) ? { status: "starting", note: `Gorget is starting (${minutesSince(t.gorgetStatus!().sinceMs)} so far, usually about 10 minutes): until then all transactions are blocked (fail closed).` }
        : health ? { status: health.status, guardAttached: health.guardAttached, safeNonce: health.safeNonce, simulator: health.simulator }
        : { status: "unavailable", note: "Gorget unavailable → all transactions are blocked (fail closed)." },
      removalScheduled: health?.removalScheduled ?? null,
      links: t.explorer ? { safe: t.explorer("address", t.safe), guard: t.explorer("address", t.guard), agentWallet: t.explorer("address", t.agentWallet), mockUsdc: t.explorer("address", t.mockUsdc) } : null,
      treasury: {
        safe: t.safe, guard: t.guard, owners: t.ownerAddresses, threshold: 2,
        balances: { mUSDC: (Number(safeMusdc) / 1e6).toString(), USDC: (Number(safeUsdc) / 1e6).toString(), ETH: formatEther(safeEth) },
        today: ledger ? { spentUsd: ledger.spent24hUsd, dailyCapUsd: ledger.dailyCapUsd, txLastHour: ledger.txCountLastHour, maxTxPerHour: ledger.maxTxPerHour } : null,
        rules: {
          maxPerTxUsd: p.maxPerTxUsdc, dailyCapUsd: p.dailyCapUsdc, maxTxPerHour: p.maxTxPerHour,
          allowedRecipients: p.allowedRecipients, allowedDelegatecallTargets: p.allowedDelegatecallTargets,
          allowedSpenders: p.allowedSpenders, ethDirectPaymentsOnly: p.ethDirectPaymentsOnly,
        },
      },
      agent: {
        wallet: t.agentWallet, usdc: (Number(walletUsdc) / 1e6).toString(),
        reservedUsd: health?.agent?.reservedUsd ?? null, executed24hUsd: health?.agent?.executed24hUsd ?? null,
        dailyCapUsd: health?.agent?.dailyCapUsd ?? null, maxPaymentsPerHour: health?.agent?.maxPaymentsPerHour ?? null,
        merchant: t.who.merchant, resource: t.merchant.resourceUrl,
      },
      publicRuns: (({ full, ...u }) => u)(publicUsage()),
      warnings: await lowFunds(t).catch(() => ["could not read balances"]),
    };
  }

  /** Read-only pre-flight for the walkthrough: is everything it needs up? Each check has its own 8 s limit. */
  async function ready() {
    const checks: { name: string; ok: boolean; detail: string }[] = [];
    const add = async (name: string, f: () => Promise<string>) => {
      try { checks.push({ name, ok: true, detail: await withTimeout(f(), 8_000) }); }
      catch (e) { checks.push({ name, ok: false, detail: (e as Error).message.split("\n")[0]! }); }
    };
    const gorget = (t: Target) => async () => {
      const st = t.gorgetStatus?.();
      if (st?.state === "starting") throw new Error(`still starting (${minutesSince(st.sinceMs)} so far): ${st.detail}`);
      const h = await get(t.gorgetUrl(), "/health");
      if (h.unreachable) throw new Error("Gorget unreachable");
      const b = (h as { body: any }).body;
      if (b.status !== "ok") throw new Error(`Gorget status: ${b.status}`);
      return "ok";
    };
    await Promise.all([
      add(`${o.publicT.network}: chain`, async () => `block ${await o.publicT.real.getBlockNumber()}`),
      add(`${o.publicT.network}: Gorget`, gorget(o.publicT)),
      add(`${o.publicT.network}: test funds`, async () => { const l = await lowFunds(o.publicT); if (l.length) throw new Error(l.join("; ")); return "enough"; }),
      add("private fork: chain", async () => `block ${await o.localT.real.getBlockNumber()}`),
      add("private fork: Gorget", gorget(o.localT)),
    ]);
    // Private fork ready = walkthrough works. Public problems only mean screens 1–2 fall back to the fork.
    const fork = checks.filter((c) => c.name.startsWith("private fork")).every((c) => c.ok);
    const pub = checks.filter((c) => !c.name.startsWith("private fork")).every((c) => c.ok);
    return { ready: fork, publicChain: pub, checks: checks.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  const server: Server = createServer(async (req: IncomingMessage, res) => {
    const send = (code: number, body: unknown) => {
      const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
      if (o.allowedOrigin) headers["access-control-allow-origin"] = o.allowedOrigin;
      res.writeHead(code, headers);
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://runner");
      if (req.method === "OPTIONS") return send(204, {});
      if (req.method === "GET" && url.pathname === "/api/scenarios") {
        return send(200, SCENARIOS.map(({ id, title, attempt, expected, where, group }) => ({ id, title, attempt, expected, group, network: where === "public" ? o.publicT.network : o.localT.network })));
      }
      if (req.method === "GET" && url.pathname === "/api/activity") return send(200, activity);
      if (req.method === "GET" && url.pathname === "/api/state") return send(200, await state());
      if (req.method === "GET" && url.pathname === "/api/ready") return send(200, await ready());
      const m = url.pathname.match(/^\/api\/scenarios\/([a-z0-9-]{1,40})\/run$/);
      const speed = req.method === "POST" && url.pathname === "/api/speed";
      if ((req.method === "POST" && m) || speed) {
        const id = m?.[1] ?? "";
        if (!speed && !SCENARIOS.some((s) => s.id === id)) return send(404, { error: "unknown scenario" });
        // Behind the website's own proxy (same machine) every request comes from localhost: then use the visitor
        // address the proxy forwards. A forwarded header from anywhere else is ignored (it could be forged).
        const peer = req.socket.remoteAddress ?? "?";
        const fwd = req.headers["x-forwarded-for"];
        const loopback = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
        const ip = loopback && typeof fwd === "string" && fwd.trim() ? fwd.split(",")[0]!.trim() : peer;
        const now = Date.now();
        if (now - (lastRun.get(ip) ?? 0) < rateLimitMs) return send(429, { error: "Please wait a few seconds between runs." });
        lastRun.set(ip, now);
        // Private copy only (nothing on the real chain, no caps used); queued like the private-copy cards.
        if (speed) return send(200, await enqueue("local", async () => { await o.localT.reset?.(); return measureSpeed(o.localT, 20); }));
        const s = SCENARIOS.find((x) => x.id === id)!;
        if (s.where === "public" && !s.fallback && publicUsage().full) return send(503, { error: PUBLIC_CAP_MSG });
        return send(200, await run(id));
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: (e as Error).message.split("\n")[0] });
    }
  });
  await new Promise<void>((r) => server.listen(o.port, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${o.port}`, stop: () => new Promise((r) => server.close(() => r())) };
}
