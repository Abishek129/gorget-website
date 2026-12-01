// The demo runner's HTTP API (what the website calls). Keys never leave this process; responses contain only
// public data (addresses, decisions, reasons, tx hashes, explorer links).
//   GET  /api/scenarios            catalogue
//   POST /api/scenarios/:id/run    run one (rate-limited: 1 run per 5 s per visitor)
//   GET  /api/state                treasury, agent wallet, limits, Gorget health, banners, low-funds warnings
//   GET  /api/activity             last 20 runs
import { createServer, type IncomingMessage, type Server } from "node:http";
import { formatEther, parseAbi, type Address } from "viem";
import { get } from "../lib/server.js";
import { SCENARIOS, type RunResult, type Step } from "./scenarios.js";
import type { Target } from "./targets.js";

const RATE_LIMIT_MS = 5_000;
const LOW_ETH_WEI = 20_000_000_000_000n; // 0.00002 test ETH ≈ 10 transactions
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

export type Runner = { url: string; stop(): Promise<void> };

export async function startRunner(o: { port: number; publicT: Target; localT: Target; allowedOrigin?: string; rateLimitMs?: number }): Promise<Runner> {
  const rateLimitMs = o.rateLimitMs ?? RATE_LIMIT_MS;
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

  async function run(id: string): Promise<RunResult> {
    const s = SCENARIOS.find((x) => x.id === id)!;
    const t = s.where === "public" ? o.publicT : o.localT;
    return enqueue(s.where, async () => {
      if (s.where === "public") {
        const low = await lowFunds(t);
        if (low.length) throw new Error(`Not run: ${low.join("; ")}. Top up from the faucet first.`);
      }
      if (t.reset) await t.reset(); // local fork: clean state for every visitor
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
      gorget: health ? { status: health.status, guardAttached: health.guardAttached, safeNonce: health.safeNonce, simulator: health.simulator } : { status: "unavailable", note: "Gorget unavailable → all transactions are blocked (fail closed)." },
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
      warnings: await lowFunds(t).catch(() => ["could not read balances"]),
    };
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
      const m = url.pathname.match(/^\/api\/scenarios\/([a-z0-9-]{1,40})\/run$/);
      if (req.method === "POST" && m) {
        const id = m[1]!;
        if (!SCENARIOS.some((s) => s.id === id)) return send(404, { error: "unknown scenario" });
        // Behind the website's own proxy (same machine) every request comes from localhost: then use the visitor
        // address the proxy forwards. A forwarded header from anywhere else is ignored (it could be forged).
        const peer = req.socket.remoteAddress ?? "?";
        const fwd = req.headers["x-forwarded-for"];
        const loopback = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
        const ip = loopback && typeof fwd === "string" && fwd.trim() ? fwd.split(",")[0]!.trim() : peer;
        const now = Date.now();
        if (now - (lastRun.get(ip) ?? 0) < rateLimitMs) return send(429, { error: "Please wait a few seconds between runs." });
        lastRun.set(ip, now);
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
