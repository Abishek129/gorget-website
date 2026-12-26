"use client";
// Shared building blocks of the investor walkthroughs (/agents, /treasury): screen navigation (← → Enter),
// full screen, live runs through the demo runner (with one retry on the shared 1-run-per-5 s limit), readiness,
// and the result panel pieces. Every number shown comes from the runner; only story text lives in the pages.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { RunResult, Step } from "../components";
import { Logo } from "./Logo";

export type Ready = { ready: boolean; publicChain: boolean; checks: { name: string; ok: boolean; detail: string }[] };
export type Run = { result?: RunResult; error?: string; running: boolean; started?: number };
export type Tone = "allow" | "block" | "warn" | null;

export const fmt = (v?: number | null) => (v === undefined || v === null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
export const isPublic = (r?: RunResult) => r?.network === "Base Sepolia";
export const noteOf = (r: RunResult | undefined, label: string) => r?.steps.find((x) => x.label === label)?.note;
/** "1,000,000 USDC + 10 ETH (read from …)" → "1,000,000 USDC + 10 ETH" */
export const head = (note?: string) => note?.split(" (")[0] ?? "–";

/** Screen + runs state, keyboard and data shared by both walkthroughs. `nextRun` says what Enter runs on a screen. */
export function useWalkthrough(o: { screens: number; nextRun: (screen: number, runs: Record<string, Run>) => string | null }) {
  const [screen, setScreen] = useState(0);
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [ready, setReady] = useState<Ready | null>(null);
  const [readyErr, setReadyErr] = useState(false);
  const [state, setState] = useState<any>(null);
  const [now, setNow] = useState(Date.now());
  const busy = Object.values(runs).some((r) => r.running);

  const checkReady = useCallback(async () => {
    setReady(null); setReadyErr(false);
    // Both at once: /api/state reads the public chain (several seconds), so don't wait for /api/ready first.
    fetch("/api/state", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then(setState).catch(() => setState(null));
    try {
      const r = await fetch("/api/ready", { cache: "no-store" });
      if (!r.ok) throw new Error();
      setReady(await r.json());
    } catch { setReadyErr(true); }
  }, []);
  useEffect(() => { void checkReady(); }, [checkReady]);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [busy]);

  const run = useCallback(async (id: string) => {
    setRuns((m) => ({ ...m, [id]: { running: true, started: Date.now() } }));
    const call = () => fetch(`/api/scenarios/${id}/run`, { method: "POST", cache: "no-store" });
    try {
      let r = await call();
      if (r.status === 429) { await new Promise((w) => setTimeout(w, 5_200)); r = await call(); } // shared 1-run-per-5 s limit
      const body = await r.json().catch(() => ({}));
      setRuns((m) => ({ ...m, [id]: r.ok ? { running: false, result: body } : { running: false, error: body.error ?? `The demo answered ${r.status}.` } }));
    } catch {
      setRuns((m) => ({ ...m, [id]: { running: false, error: "The demo can’t be reached. (With Gorget unreachable, nothing can be approved: fail closed.)" } }));
    }
  }, []);

  const go = useCallback((d: number) => setScreen((x) => Math.min(o.screens - 1, Math.max(0, x + d))), [o.screens]);
  const { nextRun } = o;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      const id = nextRun(screen, runs);
      if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(-1); }
      else if (e.key === "Enter" && id && !busy) { e.preventDefault(); void run(id); }
      else if (e.key === "Enter" && screen === 0) { e.preventDefault(); go(1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, run, busy, screen, runs, nextRun]);

  return { screen, setScreen, go, runs, run, busy, now, ready, readyErr, checkReady, state };
}

const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => undefined);

/** Page chrome: logo, label, full-screen button, Back / progress dots / Next. */
export function Shell({ label, screen, screens, setScreen, go, dot, children }: {
  label: string; screen: number; screens: number; setScreen: (i: number) => void; go: (d: number) => void; dot: (i: number) => Tone; children: ReactNode;
}) {
  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden">
      <div className="bg-grid pointer-events-none absolute inset-x-0 top-0 h-[34rem]" aria-hidden="true" />
      <div className="glow pointer-events-none absolute left-1/2 top-[-14rem] h-[30rem] w-[56rem] -translate-x-1/2 opacity-50" aria-hidden="true" />
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <div className="flex items-center gap-3 text-xs">
          <span className="hidden font-code uppercase tracking-[0.18em] text-faint sm:inline">{label}</span>
          <button onClick={fullscreen} className="rounded-full border border-gold/30 px-3 py-1.5 text-gold-soft transition hover:border-gold">Full screen</button>
        </div>
      </header>
      <section className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 pb-8">{children}</section>
      <footer className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-6 pb-6">
        <button onClick={() => go(-1)} disabled={screen === 0} className="rounded-full px-4 py-2 text-sm text-muted transition hover:text-bone disabled:opacity-0">← Back</button>
        <ol className="flex items-center gap-2" aria-label="Progress">
          {Array.from({ length: screens }, (_, i) => {
            const t = dot(i);
            const c = i === screen ? "w-6 bg-gold" : t === "allow" ? "bg-allow" : t === "block" ? "bg-block" : t === "warn" ? "bg-[#e2b04a]" : "bg-white/15";
            return <li key={i}><button onClick={() => setScreen(i)} aria-label={`Screen ${i + 1}`} aria-current={i === screen} className={`block h-2 w-2 rounded-full transition-all ${c}`} /></li>;
          })}
        </ol>
        <button onClick={() => go(1)} disabled={screen === screens - 1} className="rounded-full border border-gold/40 px-5 py-2 text-sm text-gold-soft transition hover:border-gold hover:text-gold disabled:opacity-0">Next →</button>
      </footer>
    </main>
  );
}

/** Left column of a story screen. */
export function StoryText({ n, kicker, title, story, rule, icon }: { n: number; kicker: string; title: ReactNode; story: ReactNode; rule: ReactNode; icon: ReactNode }) {
  return (
    <div>
      <p className="mb-4 font-code text-xs uppercase tracking-[0.22em] text-gold">{String(n).padStart(2, "0")} · {kicker}</p>
      <h1 className="font-display text-4xl leading-[1.08] font-medium tracking-tight text-bone sm:text-5xl">{title}</h1>
      <div className="mt-5 text-lg leading-relaxed text-muted">{story}</div>
      <div className="hairline my-7" />
      <p className="text-sm leading-relaxed text-bone">{icon}{rule}</p>
    </div>
  );
}

/** Run button → live timer → error, or the result rendered by the page. */
export function RunPanel({ run, now, busy, onRun, cta = "Run it live", runningText = "Running live: Gorget is checking it…", minH = "min-h-[22rem]", children }: {
  run?: Run; now: number; busy: boolean; onRun: () => void; cta?: string; runningText?: string; minH?: string; children: (r: RunResult) => ReactNode;
}) {
  const r = run?.result;
  return (
    <div className={`panel ${minH} p-6 sm:p-8`}>
      {!run && (
        <div className="flex h-full min-h-[16rem] flex-col items-center justify-center gap-4 text-center">
          <button onClick={onRun} disabled={busy} className="rounded-full bg-gold px-8 py-3.5 text-base font-semibold text-ink transition hover:bg-gold-soft disabled:opacity-50">{cta}</button>
          <p className="text-xs text-faint">or press Enter</p>
        </div>
      )}
      {run?.running && (
        <div className="flex min-h-[16rem] flex-col items-center justify-center gap-3 text-center">
          <span className="pulse-dot h-3 w-3 rounded-full bg-gold" />
          <p className="font-code text-3xl text-bone">{(((now - (run.started ?? now)) / 1000) || 0).toFixed(1)} s</p>
          <p className="text-sm text-muted">{runningText}</p>
        </div>
      )}
      {run?.error && (
        <div className="flex min-h-[16rem] flex-col items-center justify-center gap-4 text-center">
          <p className="text-sm text-block">{run.error}</p>
          <button onClick={onRun} disabled={busy} className="rounded-full border border-gold/40 px-5 py-2 text-sm text-gold-soft hover:border-gold">Try again</button>
        </div>
      )}
      {r && !run?.running && (
        <div className="grid gap-5">
          {children(r)}
          <Steps r={r} />
          <button onClick={onRun} disabled={busy} className="justify-self-start text-xs text-faint hover:text-gold-soft disabled:opacity-40">Run again</button>
        </div>
      )}
    </div>
  );
}

/** Verdict stamp + where it ran. `outline` = a bad outcome that is not a Gorget decision (e.g. a drained Safe). */
export function Verdict({ text, tone, network, outline = false }: { text: string; tone: Tone; network: string; outline?: boolean }) {
  const bg = tone === "allow" ? "bg-allow" : tone === "block" ? "bg-block" : "bg-[#e2b04a]";
  const pub = network === "Base Sepolia";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className={`stamp rounded-lg px-4 py-2 text-lg font-bold tracking-[0.14em] ${outline ? "border-2 border-block text-block" : `text-ink ${bg}`}`}>{text}</span>
      <span className={`rounded-full px-3 py-1 text-xs ${pub ? "border border-gold/40 text-gold-soft" : "border border-white/15 text-muted"}`}>
        {pub ? "Base Sepolia · public testnet" : network === "local fork" ? "Private copy of Base Sepolia" : network}
      </span>
    </div>
  );
}

export function Fact({ label, value, tone = "plain" }: { label: string; value: string; tone?: "plain" | "allow" | "block" }) {
  return (
    <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className={`mt-1 font-code text-xl ${tone === "allow" ? "text-allow" : tone === "block" ? "text-block" : "text-bone"}`}>{value}</dd>
    </div>
  );
}
export function Line({ ok, text }: { ok: boolean; text: ReactNode }) {
  return <li className="flex list-none gap-2 text-sm text-muted"><span className={ok ? "text-allow" : "text-block"}>{ok ? "✓" : "✗"}</span><span>{text}</span></li>;
}
/** Gorget's reasons, with long addresses shortened for the screen (0x2aF9…CF4D3); the full text stays in "Every step". */
const shortAddrs = (t: string) => t.replace(/0x[0-9a-fA-F]{40}/g, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`);
export function Reasons({ s }: { s?: Step }) {
  if (!s?.reasons?.length) return null;
  return <ul className="grid gap-2">{s.reasons.map((x, i) => <Line key={i} ok={false} text={<>{shortAddrs(x.message)} <span className="font-code text-[11px] text-faint">{x.rule}</span></>} />)}</ul>;
}
export function Explorer({ r, text }: { r: RunResult; text: string }) {
  const tx = r.steps.find((x) => x.onchain?.url)?.onchain;
  if (!tx?.url || !isPublic(r)) return null;
  return <a href={tx.url} target="_blank" rel="noopener noreferrer" className="text-sm text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">{text} ↗</a>;
}

/** Every step, folded away (for questions). */
export function Steps({ r }: { r: RunResult }) {
  return (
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
  );
}

/** Pre-flight panel on the intro screen. */
export function ReadyPanel({ ready, readyErr, recheck, publicNote }: { ready: Ready | null; readyErr: boolean; recheck: () => void; publicNote: string }) {
  return (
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
              {ready.ready ? (ready.publicChain ? "All systems ready ✓" : publicNote) : "Not ready: the private chain copy has a problem."}
            </p>
            <ul className="mt-3 grid gap-1 text-xs text-faint">
              {ready.checks.map((c) => <li key={c.name}><span className={c.ok ? "text-allow" : "text-block"}>{c.ok ? "✓" : "✗"}</span> {c.name}: {c.detail}</li>)}
            </ul>
          </>
        )}
    </div>
  );
}
