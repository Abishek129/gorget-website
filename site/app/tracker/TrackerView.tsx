"use client";
// Step 42: the tracker page body. Refreshes from /api/tracker every minute; the badge says honestly how fresh the data is
// (live, delayed, or offline with the last data received).
import { useEffect, useState } from "react";
import type { TrackerDay, TrackerFeed, TrackerIncident, TrackerResult } from "@/lib/tracker";

const RULES: Record<string, string> = {
  R0: "gas-refund fields set",
  R2: "delegatecall outside Safe's own batching",
  R3: "Safe logic contract (slot 0) changed",
  R4: "owners or threshold changed",
  R5: "module, guard or fallback handler changed",
  R10: "token spending permission granted",
  R14: "unlimited token approval",
};
const CHAIN_NAME: Record<string, string> = { base: "Base", ethereum: "Ethereum" };

const usd = (n: number) => n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(n < 10 ? 2 : 0)}`;
const int = (n: number) => Math.round(n).toLocaleString("en-US");
function ago(iso: string | null | undefined, now: number) {
  if (!iso) return "unknown";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
const lagText = (s: number | null) => s === null ? "unknown" : s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;

function sumDays(days: Record<string, TrackerDay>, from?: string) {
  const t = { safeTxs: 0, flaggedTxs: 0, usdAtRisk: 0, usdScanned: 0, moduleTxs: 0, moduleFlagged: 0, moduleUsdAtRisk: 0 };
  for (const [d, v] of Object.entries(days)) {
    if (from && d < from) continue;
    t.safeTxs += v.safeTxs; t.flaggedTxs += v.flaggedTxs; t.usdAtRisk += v.usdAtRisk; t.usdScanned += v.usdScanned;
    t.moduleTxs += v.moduleTxs; t.moduleFlagged += v.moduleFlagged; t.moduleUsdAtRisk += v.moduleUsdAtRisk;
  }
  return t;
}

export function TrackerView({ initial }: { initial: TrackerResult }) {
  const [res, setRes] = useState<TrackerResult>(initial);
  const [now, setNow] = useState(() => Date.parse(initial.fetchedAt));
  const [chain, setChain] = useState<string>("all");
  const [modulesOnly, setModulesOnly] = useState(false);

  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const poll = setInterval(async () => {
      try { const r = await fetch("/api/tracker", { cache: "no-store" }); if (r.ok) setRes(await r.json()); } catch { /* keep what we have */ }
    }, 60_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, []);

  if (!res.feed) {
    return (
      <div className="mt-10 rounded-xl border border-gold/20 bg-gold/[0.04] px-6 py-5 text-sm text-muted">
        <StatusBadge mode="offline" /> <span className="ml-2">The live tracker is not running right now, so there is no data to show. Check back soon.</span>
      </div>
    );
  }
  const f = res.feed;
  const chains = Object.keys(f.chains).sort();
  const incidents = f.incidents.filter((x) => (chain === "all" || x.chain === chain) && (!modulesOnly || x.source === "module"));

  return (
    <div className="mt-10 grid gap-8" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
        <StatusBadge mode={res.mode} />
        {res.mode === "live" && <span>Updated {ago(f.live?.updatedAt, now)} · refreshes every minute</span>}
        {res.mode === "delayed" && <span>The tracker PC last reported {ago(f.live?.updatedAt, now)}; it may be catching up or paused.</span>}
        {res.mode === "offline" && <span>The live tracker is not running right now. Showing the last data received, from {ago(f.servedAt, now)}.</span>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {chains.map((k) => <ChainCard key={k} k={k} f={f} now={now} showLive={res.mode !== "offline"} />)}
      </div>

      <div className="panel p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl text-bone">Flagged transactions</h2>
            <p className="mt-1 text-xs text-faint">Newest {f.incidents.length} of {int(f.incidentsTotal)} in the last 30 days</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {["all", ...chains].map((c) => (
              <button key={c} type="button" onClick={() => setChain(c)} aria-pressed={chain === c}
                className={`rounded-full border px-3 py-1 ${chain === c ? "border-gold bg-gold/10 text-gold-soft" : "border-gold/20 text-muted hover:text-bone"}`}>
                {c === "all" ? "All chains" : CHAIN_NAME[c] ?? c}
              </button>
            ))}
            <label className="ml-2 inline-flex cursor-pointer items-center gap-2 text-muted">
              <input type="checkbox" checked={modulesOnly} onChange={(e) => setModulesOnly(e.target.checked)} className="accent-[#d4af37]" />
              Via module only
            </label>
          </div>
        </div>
        {incidents.length === 0 ? <p className="mt-6 text-sm text-muted">Nothing flagged for this filter yet.</p> : (
          <ul className="mt-6 grid gap-3">{incidents.map((x) => <IncidentRow key={x.id} x={x} now={now} />)}</ul>
        )}
      </div>

      <ModulesPanel f={f} />

      <details className="panel p-5 text-sm text-muted sm:p-6">
        <summary className="cursor-pointer text-bone">How this is measured</summary>
        <ul className="mt-4 grid list-disc gap-2 pl-5 leading-relaxed">{f.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
      </details>
    </div>
  );
}

function StatusBadge({ mode }: { mode: TrackerResult["mode"] }) {
  const s = {
    live: ["LIVE", "border-allow/50 bg-allow/10 text-allow", true],
    delayed: ["DELAYED", "border-gold/50 bg-gold/10 text-gold-soft", false],
    offline: ["OFFLINE", "border-block/50 bg-block/10 text-block", false],
  }[mode] as [string, string, boolean];
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-[11px] font-bold tracking-wider ${s[1]}`}>
      {s[2] && <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-allow" />}{s[0]}
    </span>
  );
}

function ChainCard({ k, f, now, showLive }: { k: string; f: TrackerFeed; now: number; showLive: boolean }) {
  const c = f.chains[k]!;
  const today = new Date(now).toISOString().slice(0, 10);
  const day = sumDays(c.days, today), week = sumDays(c.days);
  const m = f.modules[k];
  return (
    <div className="panel p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-2xl text-bone">{CHAIN_NAME[k] ?? k}</h2>
        <p className="text-xs text-faint">
          block {int(c.lastBlock)}{showLive && c.live ? <> · {c.live.lastScanOk ? `${lagText(c.live.lagSec)} behind the chain` : "last scan failed, retrying"}</> : null}
        </p>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
        <Stat label="Safe txs checked today" value={int(day.safeTxs)} sub={`${int(week.safeTxs)} in 7 days`} />
        <Stat label="Flagged today" value={int(day.flaggedTxs)} sub={`${int(week.flaggedTxs)} in 7 days`} warn={day.flaggedTxs > 0} />
        <Stat label="At risk in flagged txs (7 days)" value={usd(week.usdAtRisk)} sub={`of ${usd(week.usdScanned)} moved`} />
        <Stat label="Module executions (7 days)" value={int(week.moduleTxs)} sub={`${int(week.moduleFlagged)} flagged · ${usd(week.moduleUsdAtRisk)} at risk`} warn={week.moduleFlagged > 0} />
      </dl>
      {m && <p className="mt-4 text-xs text-faint">{int(m.withModules)} Safes seen with modules enabled{m.unknown ? ` · ${m.unknown} couldn't be read` : ""}</p>}
    </div>
  );
}

function Stat({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-1 font-display text-2xl ${warn ? "text-gold-soft" : "text-bone"}`}>{value}</dd>
      {sub && <dd className="text-xs text-faint">{sub}</dd>}
    </div>
  );
}

function IncidentRow({ x, now }: { x: TrackerIncident; now: number }) {
  return (
    <li className="rounded-xl border border-gold/10 bg-ink-2/60 p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">{ago(x.time, now)}</span>
        <span className="rounded bg-ink-3 px-2 py-0.5 text-muted">{CHAIN_NAME[x.chain] ?? x.chain}</span>
        {x.rules.map((r) => <span key={r} title={RULES[r]} className="rounded bg-block/15 px-2 py-0.5 font-mono font-bold text-block">{r}</span>)}
        {x.label && <span className="rounded border border-gold/30 px-2 py-0.5 text-gold-soft">{x.label}</span>}
        {x.executed === false && <span className="rounded bg-ink-3 px-2 py-0.5 text-muted">tx failed</span>}
        <span className="ml-auto font-mono text-bone">{x.usd_at_risk > 0 ? `${usd(x.usd_at_risk)} at risk` : ""}</span>
      </div>
      <p className="mt-2 text-sm text-bone">{x.rules.map((r) => RULES[r] ?? r).join(" · ")}</p>
      <ul className="mt-1 grid gap-0.5 text-xs text-muted">{x.details.slice(0, 3).map((d, i) => <li key={i} className="break-words">{d}</li>)}</ul>
      <p className="mt-2 text-xs text-faint">
        Safe <span className="font-mono">{x.safe}</span> · <a href={x.explorer} target="_blank" rel="noopener noreferrer" className="font-mono text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">{x.tx_hash.slice(0, 10)}…{x.tx_hash.slice(-6)}</a>
      </p>
    </li>
  );
}

function ModulesPanel({ f }: { f: TrackerFeed }) {
  const rows = Object.entries(f.modules).flatMap(([k, m]) => m.latest.slice(0, 12).map((s) => ({ k, ...s })));
  if (!rows.length) return null;
  return (
    <div className="panel p-5 sm:p-6">
      <h2 className="font-display text-2xl text-bone">Safes with modules enabled</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted">A module can move a Safe's funds without any owner signature, and a Safe Guard (v1.4.1) never sees those transactions. Gorget's own rules refuse to add one.</p>
      <ul className="mt-5 grid gap-2 text-xs sm:grid-cols-2">
        {rows.map((s) => (
          <li key={`${s.k}:${s.safe}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-gold/10 px-3 py-2">
            <span className="rounded bg-ink-3 px-2 py-0.5 text-muted">{CHAIN_NAME[s.k] ?? s.k}</span>
            <span className="font-mono text-bone">{s.safe}</span>
            <span className="text-faint">{s.status === "unknown" ? "couldn't read the list" : `${s.modules.length}${s.more_than_10 ? "+" : ""} module${s.modules.length === 1 ? "" : "s"}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
