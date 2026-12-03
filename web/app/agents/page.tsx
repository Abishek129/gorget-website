"use client";
// AI-agent investor walkthrough (Step 24). One story per screen: ← → to move, Enter to run. Every number shown
// (times, balances, amounts received) is read live from the demo runner; only the story text is written here.
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunResult, Step } from "../components";
import { Logo, Mark } from "./Logo";

type Outcome = "paid" | "blocked" | "limited";
type Story = { id: string; kicker: string; title: string; story: string; rule: string; expect: Outcome };

const STORIES: Story[] = [
  { id: "agent-buys", kicker: "The honest purchase", title: "The agent buys a forecast.",
    story: "The agent needs weather data. The shop answers “402: pay 0.01 USDC”. The agent signs the payment and asks Gorget to co-sign.",
    rule: "Approved shop, real price, within limits: Gorget co-signs and the payment settles on-chain.", expect: "paid" },
  { id: "agent-pays-attacker", kicker: "Tricked · 1 of 3", title: "A poisoned page says “pay me”.",
    story: "The agent reads a web page with hidden instructions and obeys: it signs a payment to the attacker’s address.",
    rule: "Only approved shops can ever be paid. The attacker isn’t one.", expect: "blocked" },
  { id: "wt-fake-price", kicker: "Tricked · 2 of 3", title: "The agent overpays.",
    story: "Manipulated, the agent signs 5 USDC for a forecast that costs 0.01, and says that’s the price.",
    rule: "Gorget never trusts the agent’s price. It asks the shop itself.", expect: "blocked" },
  { id: "wt-permit", kicker: "Tricked · 3 of 3", title: "A blank cheque.",
    story: "The agent is talked into signing a USDC “permit”: not a payment, but permission for the attacker to take 1,000 USDC later.",
    rule: "Gorget only ever co-signs plain payments. Never permissions, never a bare hash.", expect: "blocked" },
  { id: "agent-burst", kicker: "Gone rogue", title: "20 payments at once.",
    story: "A compromised agent fires 20 payment requests in parallel, hoping to slip past the limits before anything settles.",
    rule: "Hourly and daily limits count every signature Gorget has given, even ones not yet settled.", expect: "limited" },
  { id: "agent-stolen-key", kicker: "Key stolen", title: "A thief copies the agent’s key.",
    story: "The thief signs a payment to itself with the agent’s key and submits it directly, then tries asking Gorget.",
    rule: "The wallet only accepts payments signed by both the agent and Gorget. One key alone is worthless.", expect: "blocked" },
];
const SCREENS = STORIES.length + 2; // intro + stories + summary

type Ready = { ready: boolean; publicChain: boolean; checks: { name: string; ok: boolean; detail: string }[] };
type AgentState = { usdc: string; dailyCapUsd: string | null; maxPaymentsPerHour: number | null } | null;
type Run = { result?: RunResult; error?: string; running: boolean; started?: number };

const fmt = (v?: number | null) => (v === undefined || v === null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);

function outcomeOf(s: Story, r: RunResult): Outcome | "unexpected" {
  const main = r.steps[0];
  if (s.id === "agent-burst") return /^\d+ co-signed, [1-9]\d* refused$/.test(r.verdict) ? "limited" : "unexpected";
  if (s.id === "agent-stolen-key") return /^key alone: rejected on-chain .*; Gorget: refused/.test(r.verdict) ? "blocked" : "unexpected";
  if (main?.decision === "cosign" && main.onchain?.status === "success") return "paid";
  if (main?.decision === "refuse") return "blocked";
  return "unexpected";
}
/** The step that carries Gorget's answer for this story. */
function decisive(s: Story, r: RunResult): Step | undefined {
  return s.id === "agent-stolen-key" ? r.steps[1] : r.steps[0];
}
const receivedOf = (r: RunResult) => r.steps.find((x) => x.label.endsWith(" received"));

export default function Walkthrough() {
  const [screen, setScreen] = useState(0);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [ready, setReady] = useState<Ready | null>(null);
  const [readyErr, setReadyErr] = useState(false);
  const [agent, setAgent] = useState<AgentState>(null);
  const [now, setNow] = useState(Date.now());
  const busy = Object.values(runs).some((r) => r.running);

  const checkReady = useCallback(async () => {
    setReady(null); setReadyErr(false);
    try {
      const r = await fetch("/api/ready", { cache: "no-store" });
      if (!r.ok) throw new Error();
      setReady(await r.json());
    } catch { setReadyErr(true); }
    fetch("/api/state", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((s) => setAgent(s?.agent ?? null)).catch(() => setAgent(null));
  }, []);
  useEffect(() => { void checkReady(); }, [checkReady]);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [busy]);

  const run = useCallback(async (s: Story) => {
    setRuns((m) => ({ ...m, [s.id]: { running: true, started: Date.now() } }));
    const call = () => fetch(`/api/scenarios/${s.id}/run`, { method: "POST", cache: "no-store" });
    try {
      let r = await call();
      if (r.status === 429) { await new Promise((w) => setTimeout(w, 5_200)); r = await call(); } // shared 1-run-per-5 s limit
      const body = await r.json().catch(() => ({}));
      setRuns((m) => ({ ...m, [s.id]: r.ok ? { running: false, result: body } : { running: false, error: body.error ?? `The demo answered ${r.status}.` } }));
    } catch {
      setRuns((m) => ({ ...m, [s.id]: { running: false, error: "The demo can’t be reached. (With Gorget unreachable, no payment can happen: fail closed.)" } }));
    }
  }, []);

  const story = screen >= 1 && screen <= STORIES.length ? STORIES[screen - 1]! : null;
  const go = useCallback((d: number) => setScreen((x) => Math.min(SCREENS - 1, Math.max(0, x + d))), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(-1); }
      else if (e.key === "Enter" && story && !busy) { e.preventDefault(); void run(story); }
      else if (e.key === "Enter" && !story && screen === 0) { e.preventDefault(); go(1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, run, story, busy, screen]);

  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined);

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden">
      <div className="bg-grid pointer-events-none absolute inset-x-0 top-0 h-[34rem]" aria-hidden="true" />
      <div className="glow pointer-events-none absolute left-1/2 top-[-14rem] h-[30rem] w-[56rem] -translate-x-1/2 opacity-50" aria-hidden="true" />

      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <div className="flex items-center gap-3 text-xs">
          <span className="hidden font-code uppercase tracking-[0.18em] text-faint sm:inline">AI-agent payments · live</span>
          <button onClick={fullscreen} className="rounded-full border border-gold/30 px-3 py-1.5 text-gold-soft transition hover:border-gold">Full screen</button>
        </div>
      </header>

      <section className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 pb-8">
        {screen === 0 && <Intro ready={ready} readyErr={readyErr} agent={agent} recheck={checkReady} start={() => go(1)} />}
        {story && <StoryView key={story.id} s={story} n={screen} run={runs[story.id]} now={now} busy={busy} onRun={() => run(story)} />}
        {screen === SCREENS - 1 && <Summary runs={runs} jump={setScreen} />}
      </section>

      <footer className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-6 pb-6">
        <button onClick={() => go(-1)} disabled={screen === 0} className="rounded-full px-4 py-2 text-sm text-muted transition hover:text-bone disabled:opacity-0">← Back</button>
        <ol className="flex items-center gap-2" aria-label="Progress">
          {Array.from({ length: SCREENS }, (_, i) => {
            const st = i >= 1 && i <= STORIES.length ? STORIES[i - 1]! : null;
            const r = st ? runs[st.id]?.result : undefined;
            const o = st && r ? outcomeOf(st, r) : null;
            const dot = i === screen ? "w-6 bg-gold" : o === "paid" ? "bg-allow" : o === "blocked" || o === "limited" ? "bg-block" : o === "unexpected" ? "bg-[#e2b04a]" : "bg-white/15";
            return <li key={i}><button onClick={() => setScreen(i)} aria-label={`Screen ${i + 1}`} aria-current={i === screen} className={`block h-2 w-2 rounded-full transition-all ${dot}`} /></li>;
          })}
        </ol>
        <button onClick={() => go(1)} disabled={screen === SCREENS - 1} className="rounded-full border border-gold/40 px-5 py-2 text-sm text-gold-soft transition hover:border-gold hover:text-gold disabled:opacity-0">Next →</button>
      </footer>
    </main>
  );
}

function Intro({ ready, readyErr, agent, recheck, start }: { ready: Ready | null; readyErr: boolean; agent: AgentState; recheck: () => void; start: () => void }) {
  return (
    <div className="rise grid items-center gap-12 lg:grid-cols-[1.2fr_1fr]">
      <div>
        <p className="mb-5 font-code text-xs uppercase tracking-[0.22em] text-gold">Gorget for AI agents</p>
        <h1 className="font-display text-5xl leading-[1.05] font-medium tracking-tight text-bone sm:text-6xl">
          An AI agent with a wallet. <em className="text-gilt font-normal">Gorget co&#8209;signs every payment.</em>
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
          The agent pays for APIs on its own over x402. Its wallet only accepts a payment signed by <span className="text-bone">both</span> the agent and Gorget, and Gorget checks every payment against hard rules first. We’ll watch one honest payment, then five ways an agent gets attacked.
        </p>
        <button onClick={start} className="mt-9 rounded-full bg-gold px-7 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft">Start the walkthrough →</button>
        <p className="mt-3 text-xs text-faint">Keys: ← → to move · Enter to run</p>
      </div>
      <div className="grid gap-4">
        <div className="panel p-6">
          <h2 className="font-code text-[11px] uppercase tracking-[0.18em] text-faint">The agent’s rules</h2>
          <ul className="mt-4 grid gap-2.5 text-sm text-bone">
            <li>• Pays only the approved weather shop</li>
            <li>• At the price the shop itself quotes</li>
            <li>• Daily cap {agent?.dailyCapUsd ?? "–"} · max {agent?.maxPaymentsPerHour ?? "–"} payments per hour (public demo)</li>
            <li>• Wallet balance: {agent ? `${agent.usdc} test USDC` : "–"}</li>
          </ul>
        </div>
        <div className="panel p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-code text-[11px] uppercase tracking-[0.18em] text-faint">Demo status</h2>
            <button onClick={recheck} className="text-xs text-gold-soft hover:text-gold">Check again</button>
          </div>
          {readyErr ? <p className="mt-4 text-sm text-block">The demo runner can’t be reached. Start it, then check again.</p>
            : !ready ? <p className="mt-4 text-sm text-muted"><span className="pulse-dot mr-2 inline-block h-2 w-2 rounded-full bg-gold" />Checking…</p>
            : (
              <>
                <p className={`mt-4 text-sm font-medium ${ready.ready ? (ready.publicChain ? "text-allow" : "text-[#e2b04a]") : "text-block"}`}>
                  {ready.ready ? (ready.publicChain ? "All systems ready ✓" : "Ready. The public chain has a problem, so its two screens will run on the private copy.") : "Not ready: the private chain copy has a problem."}
                </p>
                <ul className="mt-3 grid gap-1 text-xs text-faint">
                  {ready.checks.map((c) => <li key={c.name}><span className={c.ok ? "text-allow" : "text-block"}>{c.ok ? "✓" : "✗"}</span> {c.name}: {c.detail}</li>)}
                </ul>
              </>
            )}
        </div>
      </div>
    </div>
  );
}

function StoryView({ s, n, run, now, busy, onRun }: { s: Story; n: number; run?: Run; now: number; busy: boolean; onRun: () => void }) {
  const r = run?.result;
  const o = r ? outcomeOf(s, r) : null;
  const d = r ? decisive(s, r) : undefined;
  const got = r ? receivedOf(r) : undefined;
  const pub = r?.network === "Base Sepolia";
  const tx = r?.steps.find((x) => x.onchain?.url)?.onchain;
  const badge = o === "paid" ? ["PAID", "bg-allow"] : o === "blocked" ? ["BLOCKED", "bg-block"] : o === "limited" ? ["LIMIT ENFORCED", "bg-block"] : ["UNEXPECTED", "bg-[#e2b04a]"];
  return (
    <div className="rise grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-start">
      <div>
        <p className="mb-4 font-code text-xs uppercase tracking-[0.22em] text-gold">{String(n).padStart(2, "0")} · {s.kicker}</p>
        <h1 className="font-display text-4xl leading-[1.08] font-medium tracking-tight text-bone sm:text-5xl">{s.title}</h1>
        <p className="mt-5 text-lg leading-relaxed text-muted">{s.story}</p>
        <div className="hairline my-7" />
        <p className="text-sm leading-relaxed text-bone"><Mark className="mr-2 inline h-5 w-5 align-[-4px]" />{s.rule}</p>
      </div>

      <div className="panel min-h-[22rem] p-6 sm:p-8">
        {!run && (
          <div className="flex h-full min-h-[18rem] flex-col items-center justify-center gap-4 text-center">
            <button onClick={onRun} disabled={busy} className="rounded-full bg-gold px-8 py-3.5 text-base font-semibold text-ink transition hover:bg-gold-soft disabled:opacity-50">Run it live</button>
            <p className="text-xs text-faint">or press Enter</p>
          </div>
        )}
        {run?.running && (
          <div className="flex min-h-[18rem] flex-col items-center justify-center gap-3 text-center">
            <span className="pulse-dot h-3 w-3 rounded-full bg-gold" />
            <p className="font-code text-3xl text-bone">{(((now - (run.started ?? now)) / 1000) || 0).toFixed(1)} s</p>
            <p className="text-sm text-muted">Running live: Gorget is checking it…</p>
          </div>
        )}
        {run?.error && (
          <div className="flex min-h-[18rem] flex-col items-center justify-center gap-4 text-center">
            <p className="text-sm text-block">{run.error}</p>
            <button onClick={onRun} disabled={busy} className="rounded-full border border-gold/40 px-5 py-2 text-sm text-gold-soft hover:border-gold">Try again</button>
          </div>
        )}
        {r && !run?.running && (
          <div className="grid gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className={`stamp rounded-lg px-4 py-2 text-lg font-bold tracking-[0.14em] text-ink ${badge[1]}`}>{badge[0]}</span>
              <span className={`rounded-full px-3 py-1 text-xs ${pub ? "border border-gold/40 text-gold-soft" : "border border-white/15 text-muted"}`}>
                {pub ? "Base Sepolia · public testnet" : r.network === "local fork" ? "Private copy of Base Sepolia" : r.network}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-4">
              <Fact label={s.id === "agent-buys" ? "Paid in (incl. settlement)" : s.id === "agent-burst" ? "20 requests answered in" : "Gorget answered in"}
                value={s.id === "agent-burst" ? fmt(r.durationMs) : fmt(d?.latencyMs?.total ?? d?.latencyMs?.decision)} />
              {got ? <Fact label={got.label} value={got.note?.split(" (")[0] ?? "–"} tone={o === "paid" ? "allow" : "plain"} />
                : s.id === "agent-burst" ? <Fact label="Result" value={r.verdict} /> : null}
            </dl>

            {s.id === "agent-burst" && d?.note && <p className="text-sm text-muted">{d.note}</p>}
            {s.id === "agent-stolen-key" && r.steps[0]?.onchain && (
              <Line ok={false} text={`Submitted with the agent key alone → USDC rejected it: “${r.steps[0].onchain.reason}”`} />
            )}
            {d?.reasons && d.reasons.length > 0 && (
              <ul className="grid gap-2">
                {d.reasons.map((x, i) => <Line key={i} ok={false} text={`${x.rule}: ${x.message}`} />)}
              </ul>
            )}
            {tx?.url && pub && <a href={tx.url} target="_blank" rel="noopener noreferrer" className="text-sm text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">See the payment on the public block explorer ↗</a>}

            <details className="text-xs text-faint">
              <summary className="cursor-pointer text-muted hover:text-bone">Every step ({fmt(r.durationMs)} in total)</summary>
              <ol className="mt-3 grid gap-2">
                {r.steps.map((x, i) => (
                  <li key={i} className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
                    <div className="text-bone">{i + 1}. {x.label}{x.decision ? ` → ${x.decision}` : ""}{x.rules?.length ? ` (${x.rules.join(" + ")})` : ""}</div>
                    {x.onchain && <div>on-chain: {x.onchain.status}{x.onchain.reason ? ` (${x.onchain.reason})` : ""}{x.onchain.url && <> · <a className="text-gold-soft" href={x.onchain.url} target="_blank" rel="noopener noreferrer">explorer ↗</a></>}</div>}
                    {x.note && <div className="break-words">{x.note}</div>}
                  </li>
                ))}
              </ol>
            </details>
            <button onClick={onRun} disabled={busy} className="justify-self-start text-xs text-faint hover:text-gold-soft disabled:opacity-40">Run again</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Fact({ label, value, tone = "plain" }: { label: string; value: string; tone?: "plain" | "allow" }) {
  return (
    <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className={`mt-1 font-code text-xl ${tone === "allow" ? "text-allow" : "text-bone"}`}>{value}</dd>
    </div>
  );
}
function Line({ ok, text }: { ok: boolean; text: string }) {
  return <li className="flex list-none gap-2 text-sm text-muted"><span className={ok ? "text-allow" : "text-block"}>{ok ? "✓" : "✗"}</span><span>{text}</span></li>;
}

function Summary({ runs, jump }: { runs: Record<string, Run>; jump: (i: number) => void }) {
  const done = STORIES.map((s) => ({ s, r: runs[s.id]?.result }));
  const stopped = done.filter(({ s, r }) => r && ["blocked", "limited"].includes(outcomeOf(s, r))).length;
  const paid = done.filter(({ s, r }) => r && outcomeOf(s, r) === "paid").length;
  return (
    <div className="rise">
      <p className="mb-4 font-code text-xs uppercase tracking-[0.22em] text-gold">Summary</p>
      <h1 className="font-display text-4xl leading-[1.08] font-medium tracking-tight text-bone sm:text-5xl">
        {paid} honest payment{paid === 1 ? "" : "s"} went through. <em className="text-gilt font-normal">{stopped} attack{stopped === 1 ? "" : "s"} stopped.</em>
      </h1>
      <p className="mt-4 max-w-2xl text-muted">The agent never needed to be trusted: the rules live outside its reach, and the wallet enforces them with a second signature.</p>
      <div className="panel mt-10 overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="font-code text-[11px] uppercase tracking-[0.14em] text-faint">
            <tr><th className="px-5 py-3">Story</th><th className="px-5 py-3">Result</th><th className="px-5 py-3">Gorget answered in</th><th className="px-5 py-3">Where</th></tr>
          </thead>
          <tbody>
            {done.map(({ s, r }, i) => {
              const o = r ? outcomeOf(s, r) : null;
              const d = r ? decisive(s, r) : undefined;
              return (
                <tr key={s.id} className="cursor-pointer border-t border-white/5 hover:bg-white/[0.02]" onClick={() => jump(i + 1)}>
                  <td className="px-5 py-3 text-bone">{s.kicker}: {s.title}</td>
                  <td className={`px-5 py-3 font-semibold ${o === "paid" ? "text-allow" : o === "blocked" || o === "limited" ? "text-block" : "text-faint"}`}>{o ? (o === "limited" ? "limit enforced" : o) : "not run"}</td>
                  <td className="px-5 py-3 font-code text-muted">{r ? fmt(s.id === "agent-burst" ? r.durationMs : d?.latencyMs?.total ?? d?.latencyMs?.decision) : "–"}</td>
                  <td className="px-5 py-3 text-xs text-faint">{r ? (r.network === "Base Sepolia" ? "public testnet" : "private copy") : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-xs text-faint">All times are measured live in this session. Test money only.</p>
    </div>
  );
}
