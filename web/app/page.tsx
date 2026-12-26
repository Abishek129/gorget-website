"use client";
// Gorget guided demo (Phase 8 / Step 20). Visitors need no wallet: they pick a scenario, the demo runner plays the
// owners / agent / merchant and asks Gorget like any client, and this page shows the live result.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bar, Card, Ext, HonestLimits, HowItWorks, NetworkTag, StepView, ms, short,
  type RunResult, type Scenario,
} from "./components";

type State = any;
type Activity = { at: string; id: string; title: string; network: string; verdict: string; decisionMs: number | null }[];

async function getJson(path: string) {
  const r = await fetch(path, { cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
const usd = (s?: string | null) => Number((s ?? "0").replace(/[$,]/g, ""));

export default function Page() {
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [state, setState] = useState<State | null>(null);
  const [activity, setActivity] = useState<Activity>([]);
  const [runnerDown, setRunnerDown] = useState(false);
  const [running, setRunning] = useState<Scenario | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([getJson("/api/state"), getJson("/api/activity")]);
      setState(s); setActivity(a); setRunnerDown(false);
    } catch {
      setRunnerDown(true);
    }
  }, []);

  useEffect(() => {
    getJson("/api/scenarios").then(setScenarios).catch(() => setRunnerDown(true));
    void refresh();
    const t = setInterval(refresh, 10_000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 100) / 10), 100);
    return () => clearInterval(t);
  }, [running]);

  async function run(s: Scenario) {
    setRunning(s); setElapsed(0); setResult(null); setError(null);
    setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    try {
      const r = await fetch(`/api/scenarios/${s.id}/run`, { method: "POST", cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 429) setError("Please wait a few seconds between runs (the demo is shared by everyone).");
      else if (!r.ok) setError(body.error ?? `The demo runner answered ${r.status}.`);
      else setResult(body);
    } catch {
      setError("The demo is unreachable right now.");
    } finally {
      setRunning(null);
      void refresh();
    }
  }

  const t = state?.treasury, ag = state?.agent;
  const gorgetDown = state && state.gorget?.status !== "ok";
  const groups: [string, string, Scenario[]][] = [
    ["Treasury attacks (Safe multisig)", "Each card proposes a Safe transaction. Gorget test-drives it and decides; blocked ones are then forced anyway to show the on-chain refusal.", scenarios.filter((s) => s.group === "treasury")],
    ["AI-agent payments (x402)", "An AI agent pays for an API over x402 from a wallet that needs Gorget's co-signature.", scenarios.filter((s) => s.group === "agent")],
  ];

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      {/* ---------------------------------------------------------------- header */}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold tracking-tight">Gorget</h1>
          <span className="rounded-full bg-slate-800 px-3 py-1 text-xs font-semibold text-white">Technical demo: all scenarios</span>
          <span className="rounded-full bg-blue-600 px-3 py-1 text-xs font-semibold text-white">Base Sepolia testnet · test money only</span>
        </div>
        <p className="text-sm text-slate-700">
          New here? Start with a guided walkthrough: <a href="/treasury" className="font-semibold text-blue-700 underline">Safe treasury</a> · <a href="/agents" className="font-semibold text-blue-700 underline">AI agents</a>
        </p>
        <p className="max-w-3xl text-slate-700">
          A pre-execution transaction firewall and spend guard for Safe treasuries and AI agents. Pick a scenario below: Gorget
          test-drives the transaction, checks it against hard rules and enforces the result <b>on-chain</b>. No wallet needed.
        </p>
        {state?.links && (
          <p className="text-sm text-slate-600">
            On the explorer: <Ext href={state.links.safe}>demo Safe</Ext> · <Ext href={state.links.guard}>Gorget guard</Ext> · <Ext href={state.links.agentWallet}>AI-agent wallet</Ext> · <Ext href={state.links.mockUsdc}>test token</Ext>
          </p>
        )}
        {runnerDown && <Banner tone="red">The demo is unreachable right now. (With Gorget unreachable, every transaction is blocked: that is the fail-closed design.)</Banner>}
        {gorgetDown && <Banner tone={state.gorget?.status === "starting" ? "amber" : "red"}>{state.gorget?.status === "starting" ? state.gorget.note : "Gorget unavailable → all transactions are blocked (fail closed)."}</Banner>}
        {state?.removalScheduled && <Banner tone="red">🚨 Guard removal scheduled: allowed from {new Date(Number(state.removalScheduled.readyAt) * 1000).toLocaleString()}. If this wasn't the owners, they must cancel it now.</Banner>}
        {state?.warnings?.length > 0 && <Banner tone="amber">Test funds are running low ({state.warnings.join("; ")}). Public cards may pause until topped up.</Banner>}
      </header>

      {/* ---------------------------------------------------------------- treasury + agent panels */}
      <div className="grid gap-6 md:grid-cols-2">
        <Card title="The treasury: a 2-of-3 Safe" right={state ? <span className="text-xs text-slate-500">guard {state.gorget?.guardAttached ? "attached ✓" : "NOT attached"}</span> : null}>
          {t ? (
            <div className="space-y-3 text-sm">
              <div className="text-slate-700">Owners (2 of 3 must sign): {t.owners.map((o: string) => <span key={o} className="mono mr-2 text-xs">{short(o)}</span>)}</div>
              <div className="flex flex-wrap gap-4">
                <Stat label="test USDC (mUSDC)" value={Number(t.balances.mUSDC).toLocaleString("en-US")} />
                <Stat label="Circle test USDC" value={t.balances.USDC} />
              </div>
              {t.today && (
                <div className="space-y-2">
                  <Bar label={`Spent today: ${t.today.spentUsd} of ${t.today.dailyCapUsd}`} value={usd(t.today.spentUsd)} max={usd(t.today.dailyCapUsd)} />
                  <Bar label={`Transactions this hour: ${t.today.txLastHour} of ${t.today.maxTxPerHour}`} value={t.today.txLastHour} max={t.today.maxTxPerHour} />
                </div>
              )}
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer font-medium text-slate-700">Rules in force (read-only)</summary>
                <ul className="mt-1 list-disc pl-5">
                  <li>Max ${t.rules.maxPerTxUsd.toLocaleString("en-US")} per transaction, ${t.rules.dailyCapUsd.toLocaleString("en-US")} per day, {t.rules.maxTxPerHour} transactions per hour</li>
                  <li>Approved recipients: {t.rules.allowedRecipients.map(short).join(", ")}</li>
                  <li>Batches only via Safe's MultiSendCallOnly ({short(t.rules.allowedDelegatecallTargets[0])}); no spending permissions for anyone</li>
                  <li>No change to owners, threshold, guard, modules, fallback handler or slot 0</li>
                  {t.rules.ethDirectPaymentsOnly && <li>ETH only as a direct payment (public-demo rule R12)</li>}
                </ul>
              </details>
            </div>
          ) : <Loading />}
        </Card>
        <Card title="The AI agent's wallet" right={<span className="text-xs text-slate-500">needs agent + Gorget signatures</span>}>
          {ag ? (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-4">
                <Stat label="Circle test USDC" value={ag.usdc} />
                <Stat label="signed, not yet collected" value={ag.reservedUsd ?? "–"} />
              </div>
              {ag.executed24hUsd && ag.dailyCapUsd && <Bar label={`Agent spent today: ${ag.executed24hUsd} of ${ag.dailyCapUsd}`} value={usd(ag.executed24hUsd)} max={usd(ag.dailyCapUsd)} />}
              <p className="text-xs text-slate-600">It can only pay the approved weather API, at the price Gorget reads from the API itself, within its own daily and hourly limits.</p>
            </div>
          ) : <Loading />}
        </Card>
      </div>

      {/* ---------------------------------------------------------------- scenarios */}
      {groups.map(([title, sub, list]) => (
        <Card key={title} title={title}>
          <p className="mb-3 text-sm text-slate-600">{sub}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((s) => (
              <div key={s.id} className="flex flex-col justify-between rounded-lg border border-slate-200 p-3">
                <div>
                  <div className="mb-1 flex items-start justify-between gap-2">
                    <span className="font-semibold">{s.title}</span>
                    <NetworkTag network={s.network} />
                  </div>
                  <p className="text-sm text-slate-700">{s.attempt}</p>
                  <p className="mt-1 text-xs text-slate-500">Expected: {s.expected}</p>
                </div>
                <button onClick={() => run(s)} disabled={!!running || runnerDown}
                  className="mt-3 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300">
                  {running?.id === s.id ? "Running…" : "Run"}
                </button>
              </div>
            ))}
          </div>
        </Card>
      ))}

      {/* ---------------------------------------------------------------- result */}
      <div ref={resultRef}>
        <Card title="Result" right={result ? <NetworkTag network={result.network} /> : null}>
          {running && (
            <div className="space-y-1 text-sm">
              <div className="font-medium">Running “{running.title}”… {elapsed.toFixed(1)} s</div>
              <div className="text-xs text-slate-600">
                {running.network === "Base Sepolia"
                  ? "On the public testnet each check fetches chain data over the internet (a few seconds), then real transactions are mined."
                  : "Running on a fresh private copy of the chain."}
              </div>
            </div>
          )}
          {error && <div className="text-sm text-red-700">{error}</div>}
          {!running && !result && !error && <div className="text-sm text-slate-500">Pick a scenario above and press Run.</div>}
          {result && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-lg font-semibold">{result.title}</span>
                <span className="text-sm text-slate-500">· {ms(result.durationMs)} in total</span>
              </div>
              <div className="rounded-md bg-slate-50 p-2 text-sm font-medium text-slate-800">{result.verdict}</div>
              <ol className="space-y-2">{result.steps.map((s, i) => <StepView key={i} s={s} i={i} />)}</ol>
            </div>
          )}
        </Card>
      </div>

      {/* ---------------------------------------------------------------- activity, how it works, limits */}
      <Card title="Recent runs (all visitors)">
        {activity.length === 0 ? <div className="text-sm text-slate-500">No runs yet.</div> : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500"><tr><th className="py-1">Time</th><th>Scenario</th><th>Where</th><th>Result</th><th>Decided in</th></tr></thead>
            <tbody>
              {activity.map((a, i) => (
                <tr key={i} className="border-t border-slate-100">
                  <td className="py-1 text-xs text-slate-500">{new Date(a.at).toLocaleTimeString()}</td>
                  <td>{a.title}</td>
                  <td><NetworkTag network={a.network} /></td>
                  <td className="text-xs">{a.verdict}</td>
                  <td className="text-xs">{ms(a.decisionMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="How it works"><HowItWorks /></Card>
      <Card title="Honest limits"><HonestLimits /></Card>
      <footer className="pb-6 text-center text-xs text-slate-500">Gorget prototype · Base Sepolia testnet · test money only · numbers on this page are live measurements</footer>
    </main>
  );
}

function Banner({ tone, children }: { tone: "red" | "amber"; children: React.ReactNode }) {
  const c = tone === "red" ? "border-red-300 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-amber-900";
  return <div className={`rounded-lg border px-4 py-2 text-sm font-medium ${c}`}>{children}</div>;
}
function Stat({ label, value }: { label: string; value: string }) {
  return <div><div className="text-xl font-semibold">{value}</div><div className="text-xs text-slate-500">{label}</div></div>;
}
function Loading() {
  return <div className="text-sm text-slate-500">Loading…</div>;
}


