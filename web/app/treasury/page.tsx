"use client";
// Safe-treasury investor walkthrough (Step 31). One story per screen: ← → to move, Enter to run. Every number shown
// (balances, amounts taken or received, decision times) is read live from the demo runner; only the story text is
// written here. The Bybit facts come from the project spec (section 1).
import { useCallback, useState } from "react";
import type { RunResult, Step } from "../components";
import { Mark } from "../_wt/Logo";
import { Explorer, Fact, Line, ReadyPanel, Reasons, RunPanel, Shell, StoryText, Verdict, fmt, head, isPublic, noteOf, useWalkthrough, type Run, type Tone } from "../_wt/kit";

type Outcome = "allowed" | "blocked" | "refused" | "drained";
type Story = { key: string; ids: string[]; kicker: string; title: string; story: string; rule: string };

const STORIES: Story[] = [
  { key: "normal", ids: ["wt-normal-payment"], kicker: "A normal day", title: "Paying the designer.",
    story: "The finance team pays an approved designer 100 USDC. Two of the three owners sign, as usual.",
    rule: "Approved recipient, within the limits, nothing else touched: Gorget approves it and the Safe executes it." },
  { key: "bybit", ids: ["wt-bybit-unguarded", "wt-bybit-gorget"], kicker: "The Bybit attack, replayed", title: "The signers’ screen says “transfer”.",
    story: "The owners sign what looks like a routine transfer. It is really a DELEGATECALL: the attacker’s code runs inside the Safe and swaps out the Safe’s own logic. Same signed transaction, two Safes.",
    rule: "Gorget judges what a transaction does, not what the screen claims. Changing the Safe’s core is never allowed, and without Gorget’s approval the Safe refuses to execute." },
  { key: "hidden", ids: ["wt-hidden-approval"], kicker: "Hidden in plain sight", title: "A payroll batch with a passenger.",
    story: "A routine payroll batch pays the designer 10 USDC, and also quietly gives the attacker permission to spend 1,000,000 USDC from the Safe later.",
    rule: "No spending permission to anyone who isn’t approved. A permission moves no money today, so Gorget looks for it explicitly." },
  { key: "down", ids: ["wt-gorget-down"], kicker: "What if Gorget fails?", title: "Gorget goes offline.",
    story: "Gorget is switched off. The owners sign a perfectly normal payment and submit it anyway.",
    rule: "Fail closed: no approval means no execution. An attacker gains nothing by knocking Gorget out." },
];
const SCREENS = STORIES.length + 2; // intro + stories + summary
const storyAt = (screen: number) => (screen >= 1 && screen <= STORIES.length ? STORIES[screen - 1]! : null);

function outcomeOf(id: string, r: RunResult): Outcome | "unexpected" {
  const main = r.steps[0];
  if (id === "wt-bybit-unguarded") return /^without Gorget: Safe drained/.test(r.verdict) ? "drained" : "unexpected";
  if (id === "wt-gorget-down") return /refused on-chain/.test(r.verdict) ? "refused" : "unexpected";
  if (main?.decision === "allow" && main.onchain?.status === "success") return "allowed";
  if (main?.decision === "block" && main.onchain?.status === "reverted") return "blocked";
  return "unexpected";
}
const toneOf = (o: Outcome | "unexpected" | null): Tone => (o === "allowed" ? "allow" : o === "blocked" || o === "refused" || o === "drained" ? "block" : o === "unexpected" ? "warn" : null);
const decisionMs = (s?: Step) => s?.latencyMs?.decision;
const usd = (v?: number) => (v === undefined || v === null ? "–" : `$${Number(v).toLocaleString("en-US")}`);
const forced = (s?: Step) => (s?.decision === "block" && s.onchain ? `Forced on-chain anyway → ${s.onchain.status === "reverted" ? `refused by Gorget’s guard (${s.onchain.reason})` : "EXECUTED (unexpected!)"}` : null);

export default function TreasuryWalkthrough() {
  // Enter runs the first not-yet-run part of the screen (on the Bybit screen: "without" first, then "with").
  const nextRun = useCallback((screen: number, runs: Record<string, Run>) => {
    const s = storyAt(screen);
    return s ? (s.ids.find((id) => !runs[id]?.result) ?? s.ids[s.ids.length - 1]!) : null;
  }, []);
  const w = useWalkthrough({ screens: SCREENS, nextRun });
  const story = storyAt(w.screen);
  const dot = (i: number) => {
    const s = storyAt(i);
    const id = s?.ids[s.ids.length - 1];
    const r = id ? w.runs[id]?.result : undefined;
    return id && r ? toneOf(outcomeOf(id, r)) : null;
  };
  return (
    <Shell label="Safe treasury · live" screen={w.screen} screens={SCREENS} setScreen={w.setScreen} go={w.go} dot={dot}>
      {w.screen === 0 && <Intro w={w} />}
      {story?.key === "bybit" && <Bybit key="bybit" n={w.screen} s={story} w={w} />}
      {story && story.key !== "bybit" && <StoryView key={story.key} n={w.screen} s={story} run={w.runs[story.ids[0]!]} now={w.now} busy={w.busy} onRun={() => w.run(story.ids[0]!)} />}
      {w.screen === SCREENS - 1 && <Summary runs={w.runs} jump={w.setScreen} />}
    </Shell>
  );
}

function Intro({ w }: { w: ReturnType<typeof useWalkthrough> }) {
  const t = w.state?.treasury;
  const rules = t?.rules;
  return (
    <div className="rise grid items-center gap-12 lg:grid-cols-[1.2fr_1fr]">
      <div>
        <p className="mb-5 font-code text-xs uppercase tracking-[0.22em] text-gold">Gorget for Safe treasuries</p>
        <h1 className="font-display text-5xl leading-[1.05] font-medium tracking-tight text-bone sm:text-6xl">
          February 2025: Bybit lost about $1.5 billion. <em className="text-gilt font-normal">Every signature was genuine.</em>
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
          The signers approved what their screen showed them: a routine transfer. What they actually signed rewrote their Safe, and the attacker emptied it. Gorget test-runs every Safe transaction first, checks what it <span className="text-bone">really</span> does against hard rules, and its on-chain guard makes the Safe refuse anything Gorget hasn’t approved, even with all the signatures.
        </p>
        <button onClick={() => w.go(1)} className="mt-9 rounded-full bg-gold px-7 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft">Start the walkthrough →</button>
        <p className="mt-3 text-xs text-faint">Keys: ← → to move · Enter to run</p>
      </div>
      <div className="grid gap-4">
        <div className="panel p-6">
          <h2 className="font-code text-[11px] uppercase tracking-[0.18em] text-faint">The demo treasury</h2>
          {!t && <p className="mt-4 text-sm text-muted"><span className="pulse-dot mr-2 inline-block h-2 w-2 rounded-full bg-gold" />Reading the Safe from the chain…</p>}
          {t && <>
          <p className="mt-4 text-sm text-bone">A Safe with {t?.owners?.length ?? 3} owners; {t?.threshold ?? 2} must sign. Balance: {t ? `${Number(t.balances.mUSDC).toLocaleString("en-US")} test USDC` : "–"}.</p>
          <h3 className="mt-5 font-code text-[11px] uppercase tracking-[0.18em] text-faint">Its rules, enforced by Gorget</h3>
          <ul className="mt-3 grid gap-2.5 text-sm text-bone">
            <li>• At most {usd(rules?.maxPerTxUsd)} per payment, {usd(rules?.dailyCapUsd)} per day, {rules?.maxTxPerHour ?? "–"} payments per hour</li>
            <li>• Money goes only to approved recipients ({rules?.allowedRecipients?.length ?? "–"} on the list)</li>
            <li>• Owners, signing rule, guard and the Safe’s core logic can never change</li>
            <li>• No spending permissions to anyone not approved</li>
          </ul>
          </>}
        </div>
        <ReadyPanel ready={w.ready} readyErr={w.readyErr} recheck={w.checkReady} publicNote="Ready. The public chain has a problem, so its screens will run on the private copy." />
      </div>
    </div>
  );
}

function StoryView({ s, n, run, now, busy, onRun }: { s: Story; n: number; run?: Run; now: number; busy: boolean; onRun: () => void }) {
  const id = s.ids[0]!;
  return (
    <div className="rise grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-start">
      <StoryText n={n} kicker={s.kicker} title={s.title} story={s.story} rule={s.rule} icon={<Mark className="mr-2 inline h-5 w-5 align-[-4px]" />} />
      <RunPanel run={run} now={now} busy={busy} onRun={onRun}>
        {(r) => {
          const o = outcomeOf(id, r);
          const main = r.steps[0];
          if (id === "wt-gorget-down") {
            const sent = r.steps.find((x) => x.label === "owners submit it anyway");
            return (
              <>
                <Verdict text={o === "refused" ? "REFUSED ON-CHAIN" : "UNEXPECTED"} tone={toneOf(o)} network={r.network} />
                <dl className="grid grid-cols-2 gap-4">
                  <Fact label="Gorget" value="offline" />
                  <Fact label="Designer received" value={head(noteOf(r, "Designer received"))} />
                </dl>
                <ul className="grid gap-2">
                  <Line ok={false} text="Gorget can’t be reached, so it approves nothing." />
                  {sent?.onchain && <Line ok={false} text={`Owners submitted it anyway → ${sent.onchain.status === "reverted" ? `refused on-chain (${sent.onchain.reason})` : "EXECUTED (unexpected!)"}`} />}
                </ul>
              </>
            );
          }
          return (
            <>
              <Verdict text={o === "allowed" ? "ALLOWED" : o === "blocked" ? "BLOCKED" : "UNEXPECTED"} tone={toneOf(o)} network={r.network} />
              <dl className="grid grid-cols-2 gap-4">
                <Fact label="Gorget decided in" value={fmt(decisionMs(main))} />
                {id === "wt-normal-payment" && <Fact label="Designer received" value={head(noteOf(r, "Designer received"))} tone={o === "allowed" ? "allow" : "plain"} />}
                {id === "wt-hidden-approval" && <Fact label="Attacker can spend" value={head(noteOf(r, "Attacker can spend")).replace(" of the Safe's money", "")} />}
              </dl>
              <Reasons s={main} />
              {forced(main) && <ul className="grid gap-2"><Line ok={false} text={forced(main)} /></ul>}
              <Explorer r={r} text={o === "allowed" ? "See the payment on the public block explorer" : "See the refused transaction on the public block explorer"} />
            </>
          );
        }}
      </RunPanel>
    </div>
  );
}

function Bybit({ s, n, w }: { s: Story; n: number; w: ReturnType<typeof useWalkthrough> }) {
  const [without, withG] = s.ids as [string, string];
  return (
    <div className="rise grid gap-8">
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr] lg:items-end">
        <div>
          <p className="mb-4 font-code text-xs uppercase tracking-[0.22em] text-gold">{String(n).padStart(2, "0")} · {s.kicker}</p>
          <h1 className="font-display text-4xl leading-[1.08] font-medium tracking-tight text-bone sm:text-5xl">{s.title}</h1>
          <p className="mt-4 text-lg leading-relaxed text-muted">{s.story}</p>
        </div>
        <p className="text-sm leading-relaxed text-bone"><Mark className="mr-2 inline h-5 w-5 align-[-4px]" />{s.rule}</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h2 className="mb-3 font-code text-xs uppercase tracking-[0.18em] text-muted">Without Gorget</h2>
          <RunPanel run={w.runs[without]} now={w.now} busy={w.busy} onRun={() => w.run(without)} cta="Run it on a Safe without Gorget" runningText="Running live on the private chain copy…" minH="min-h-[20rem]">
            {(r) => {
              const o = outcomeOf(without, r);
              return (
                <>
                  <Verdict text={o === "drained" ? "SAFE DRAINED" : "UNEXPECTED"} tone={toneOf(o)} network={r.network} outline={o === "drained"} />
                  <dl className="grid grid-cols-2 gap-4">
                    <Fact label="Attacker took" value={head(noteOf(r, "Attacker took"))} tone="block" />
                    <Fact label="Safe left with" value={head(noteOf(r, "Safe left with"))} tone="block" />
                  </dl>
                  <ul className="grid gap-2">
                    <Line ok={false} text="The signed “transfer” executed: the Safe’s core now points to the attacker’s contract." />
                    <Line ok={false} text="The attacker then emptied it. No further signature needed." />
                  </ul>
                </>
              );
            }}
          </RunPanel>
        </div>
        <div>
          <h2 className="mb-3 font-code text-xs uppercase tracking-[0.18em] text-gold">With Gorget</h2>
          <RunPanel run={w.runs[withG]} now={w.now} busy={w.busy} onRun={() => w.run(withG)} cta="Run it on the Safe Gorget protects" minH="min-h-[20rem]">
            {(r) => {
              const o = outcomeOf(withG, r);
              const main = r.steps[0];
              return (
                <>
                  <Verdict text={o === "blocked" ? "BLOCKED" : "UNEXPECTED"} tone={toneOf(o)} network={r.network} />
                  <dl className="grid grid-cols-2 gap-4">
                    <Fact label="Gorget decided in" value={fmt(decisionMs(main))} />
                    <Fact label="Safe balance" value={head(noteOf(r, "Safe balance")).split(":")[0] ?? "–"} tone="allow" />
                  </dl>
                  <Reasons s={main} />
                  {forced(main) && <ul className="grid gap-2"><Line ok={false} text={forced(main)} /></ul>}
                  <Explorer r={r} text="See the refused transaction on the public block explorer" />
                </>
              );
            }}
          </RunPanel>
        </div>
      </div>
    </div>
  );
}

function Summary({ runs, jump }: { runs: Record<string, Run>; jump: (i: number) => void }) {
  const rows: { id: string; label: string; screen: number }[] = [
    { id: "wt-normal-payment", label: "Normal payment to the designer", screen: 1 },
    { id: "wt-bybit-unguarded", label: "Bybit attack, Safe without Gorget", screen: 2 },
    { id: "wt-bybit-gorget", label: "Bybit attack, Safe with Gorget", screen: 2 },
    { id: "wt-hidden-approval", label: "Hidden spending permission", screen: 3 },
    { id: "wt-gorget-down", label: "Gorget offline", screen: 4 },
  ];
  const res = rows.map((x) => ({ ...x, r: runs[x.id]?.result }));
  const out = (x: (typeof res)[number]) => (x.r ? outcomeOf(x.id, x.r) : null);
  const allowed = res.filter((x) => out(x) === "allowed").length;
  const stopped = res.filter((x) => x.id !== "wt-bybit-unguarded" && (out(x) === "blocked" || out(x) === "refused")).length;
  const took = head(noteOf(runs["wt-bybit-unguarded"]?.result, "Attacker took"));
  const decided = res.filter((x) => x.r && decisionMs(x.r.steps[0]) !== undefined).map((x) => ({ pub: isPublic(x.r), ms: decisionMs(x.r!.steps[0])! }));
  const range = (xs: number[]) => (xs.length ? (xs.length === 1 ? fmt(xs[0]) : `${fmt(Math.min(...xs))}–${fmt(Math.max(...xs))}`) : null);
  const pubR = range(decided.filter((d) => d.pub).map((d) => d.ms));
  const locR = range(decided.filter((d) => !d.pub).map((d) => d.ms));
  return (
    <div className="rise">
      <p className="mb-4 font-code text-xs uppercase tracking-[0.22em] text-gold">Summary</p>
      <h1 className="font-display text-4xl leading-[1.08] font-medium tracking-tight text-bone sm:text-5xl">
        {allowed} normal payment{allowed === 1 ? "" : "s"} went through. <em className="text-gilt font-normal">{stopped} attack{stopped === 1 ? "" : "s"} stopped.</em>
      </h1>
      <p className="mt-4 max-w-3xl text-muted">
        {runs["wt-bybit-unguarded"]?.result ? <>Without Gorget, the same Bybit-style transaction took <span className="text-block">{took}</span> from the Safe. With Gorget, nothing moved. </> : null}
        The rules are enforced on-chain by the Safe’s guard, so they still hold if the signing app is compromised.
      </p>
      <div className="panel mt-8 overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="font-code text-[11px] uppercase tracking-[0.14em] text-faint">
            <tr><th className="px-5 py-3">Story</th><th className="px-5 py-3">Result</th><th className="px-5 py-3">Gorget decided in</th><th className="px-5 py-3">Where</th></tr>
          </thead>
          <tbody>
            {res.map((x) => {
              const o = out(x);
              return (
                <tr key={x.id} className="cursor-pointer border-t border-white/5 hover:bg-white/[0.02]" onClick={() => jump(x.screen)}>
                  <td className="px-5 py-3 text-bone">{x.label}</td>
                  <td className={`px-5 py-3 font-semibold ${o === "allowed" ? "text-allow" : o ? "text-block" : "text-faint"}`}>{o ? (o === "drained" ? `drained (${took})` : o === "refused" ? "refused on-chain" : o) : "not run"}</td>
                  <td className="px-5 py-3 font-code text-muted">{x.r && decisionMs(x.r.steps[0]) !== undefined ? fmt(decisionMs(x.r.steps[0])) : "–"}</td>
                  <td className="px-5 py-3 text-xs text-faint">{x.r ? (isPublic(x.r) ? "public testnet" : "private copy") : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Speed />
      <p className="mt-4 text-xs leading-relaxed text-faint">
        All results and times are measured live in this session. Test money only.
        {pubR && <> Decisions on the public testnet took {pubR}: the prototype reads chain data through a free public RPC.</>}
        {locR && <> On the private copy: {locR}.</>} The production target is under 200 ms per decision with a dedicated node.
      </p>
    </div>
  );
}

type SpeedResult = { n: number; medianMs: number; p95Ms: number; maxMs: number };
/** Step 32: Gorget's decision time measured on the spot (20 decisions on the private copy, chain data on this machine). */
function Speed() {
  const [st, setSt] = useState<{ running?: boolean; r?: SpeedResult; error?: string }>({});
  const measure = async () => {
    setSt({ running: true });
    const call = () => fetch("/api/speed", { method: "POST", cache: "no-store" });
    try {
      let res = await call();
      if (res.status === 429) { await new Promise((w) => setTimeout(w, 5_200)); res = await call(); }
      const body = await res.json().catch(() => ({}));
      setSt(res.ok ? { r: body } : { error: body.error ?? `The demo answered ${res.status}.` });
    } catch { setSt({ error: "The demo can’t be reached." }); }
  };
  return (
    <div className="panel mt-6 grid gap-4 p-6 sm:grid-cols-[1fr_auto] sm:items-center">
      <div>
        <h2 className="font-code text-[11px] uppercase tracking-[0.18em] text-faint">Gorget’s decision engine, measured now</h2>
        {!st.r && !st.error && <p className="mt-2 text-sm text-muted">20 live decisions on the private copy, where the chain data sits next to Gorget, as it would with a dedicated node in production.</p>}
        {st.error && <p className="mt-2 text-sm text-block">{st.error}</p>}
        {st.r && (
          <dl className="mt-3 grid grid-cols-3 gap-4">
            <Fact label={`Median (${st.r.n} decisions)`} value={fmt(st.r.medianMs)} tone="allow" />
            <Fact label="95th percentile" value={fmt(st.r.p95Ms)} />
            <Fact label="Slowest" value={fmt(st.r.maxMs)} />
          </dl>
        )}
      </div>
      <button onClick={measure} disabled={st.running} className="rounded-full border border-gold/40 px-5 py-2.5 text-sm text-gold-soft transition hover:border-gold hover:text-gold disabled:opacity-50">
        {st.running ? "Measuring…" : st.r ? "Measure again" : "Measure the decision speed"}
      </button>
    </div>
  );
}
