"use client";
// AI-agent investor walkthrough (Step 24; shared parts in ../_wt since Step 31). One story per screen: ← → to move,
// Enter to run. Every number shown (times, balances, amounts received) is read live from the demo runner; only the
// story text is written here.
import { useCallback } from "react";
import type { RunResult, Step } from "../components";
import { Mark } from "../_wt/Logo";
import { Explorer, Fact, Line, ReadyPanel, Reasons, RunPanel, Shell, StoryText, Verdict, fmt, head, useWalkthrough, type Run, type Tone } from "../_wt/kit";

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

function outcomeOf(s: Story, r: RunResult): Outcome | "unexpected" {
  const main = r.steps[0];
  if (s.id === "agent-burst") return /^\d+ co-signed, [1-9]\d* refused$/.test(r.verdict) ? "limited" : "unexpected";
  if (s.id === "agent-stolen-key") return /^key alone: rejected on-chain .*; Gorget: refused/.test(r.verdict) ? "blocked" : "unexpected";
  if (main?.decision === "cosign" && main.onchain?.status === "success") return "paid";
  if (main?.decision === "refuse") return "blocked";
  return "unexpected";
}
const toneOf = (o: Outcome | "unexpected" | null): Tone => (o === "paid" ? "allow" : o === "blocked" || o === "limited" ? "block" : o === "unexpected" ? "warn" : null);
/** The step that carries Gorget's answer for this story. */
const decisive = (s: Story, r: RunResult): Step | undefined => (s.id === "agent-stolen-key" ? r.steps[1] : r.steps[0]);
const receivedOf = (r: RunResult) => r.steps.find((x) => x.label.endsWith(" received"));
const storyAt = (screen: number) => (screen >= 1 && screen <= STORIES.length ? STORIES[screen - 1]! : null);

export default function AgentWalkthrough() {
  const nextRun = useCallback((screen: number) => storyAt(screen)?.id ?? null, []);
  const w = useWalkthrough({ screens: SCREENS, nextRun });
  const story = storyAt(w.screen);
  const dot = (i: number) => { const s = storyAt(i); const r = s ? w.runs[s.id]?.result : undefined; return s && r ? toneOf(outcomeOf(s, r)) : null; };
  return (
    <Shell label="AI-agent payments · live" screen={w.screen} screens={SCREENS} setScreen={w.setScreen} go={w.go} dot={dot}>
      {w.screen === 0 && <Intro w={w} />}
      {story && <StoryView key={story.id} s={story} n={w.screen} run={w.runs[story.id]} now={w.now} busy={w.busy} onRun={() => w.run(story.id)} />}
      {w.screen === SCREENS - 1 && <Summary runs={w.runs} jump={w.setScreen} />}
    </Shell>
  );
}

function Intro({ w }: { w: ReturnType<typeof useWalkthrough> }) {
  const agent = w.state?.agent;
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
        <button onClick={() => w.go(1)} className="mt-9 rounded-full bg-gold px-7 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft">Start the walkthrough →</button>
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
        <ReadyPanel ready={w.ready} readyErr={w.readyErr} recheck={w.checkReady} publicNote="Ready. The public chain has a problem, so its two screens will run on the private copy." />
      </div>
    </div>
  );
}

function StoryView({ s, n, run, now, busy, onRun }: { s: Story; n: number; run?: Run; now: number; busy: boolean; onRun: () => void }) {
  return (
    <div className="rise grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-start">
      <StoryText n={n} kicker={s.kicker} title={s.title} story={s.story} rule={s.rule} icon={<Mark className="mr-2 inline h-5 w-5 align-[-4px]" />} />
      <RunPanel run={run} now={now} busy={busy} onRun={onRun}>
        {(r) => {
          const o = outcomeOf(s, r);
          const d = decisive(s, r);
          const got = receivedOf(r);
          return (
            <>
              <Verdict text={o === "paid" ? "PAID" : o === "blocked" ? "BLOCKED" : o === "limited" ? "LIMIT ENFORCED" : "UNEXPECTED"} tone={toneOf(o)} network={r.network} />
              <dl className="grid grid-cols-2 gap-4">
                <Fact label={s.id === "agent-buys" ? "Paid in (incl. settlement)" : s.id === "agent-burst" ? "20 requests answered in" : "Gorget answered in"}
                  value={s.id === "agent-burst" ? fmt(r.durationMs) : fmt(d?.latencyMs?.total ?? d?.latencyMs?.decision)} />
                {got ? <Fact label={got.label} value={head(got.note)} tone={o === "paid" ? "allow" : "plain"} />
                  : s.id === "agent-burst" ? <Fact label="Result" value={r.verdict} /> : null}
              </dl>
              {s.id === "agent-burst" && d?.note && <p className="text-sm text-muted">{d.note}</p>}
              {s.id === "agent-stolen-key" && r.steps[0]?.onchain && <Line ok={false} text={`Submitted with the agent key alone → USDC rejected it: “${r.steps[0].onchain.reason}”`} />}
              <Reasons s={d} />
              <Explorer r={r} text="See the payment on the public block explorer" />
            </>
          );
        }}
      </RunPanel>
    </div>
  );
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
