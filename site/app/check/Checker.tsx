"use client";
// Form + report for "Check your Safe". Talks only to this site's own /api/safe-check route.
import { useEffect, useState, type FormEvent } from "react";
import type { Level, Report } from "@/lib/safe-check";

type ChainOpt = { id: number; name: string; testnet: boolean };

const LEVEL: Record<Level, { label: string; badge: string; ring: string }> = {
  critical: { label: "Critical", badge: "bg-block text-ink", ring: "border-block/50 bg-block/[0.07]" },
  high: { label: "High", badge: "bg-[#e8894a] text-ink", ring: "border-[#e8894a]/40 bg-[#e8894a]/[0.05]" },
  warning: { label: "Warning", badge: "bg-[#e2b04a] text-ink", ring: "border-[#e2b04a]/30 bg-[#e2b04a]/[0.04]" },
  unverified: { label: "Couldn't verify", badge: "bg-[#8fa3b8] text-ink", ring: "border-[#8fa3b8]/30 bg-[#8fa3b8]/[0.04]" },
  info: { label: "Info", badge: "bg-white/10 text-bone", ring: "border-white/10 bg-white/[0.02]" },
  ok: { label: "OK", badge: "bg-allow text-ink", ring: "border-allow/25 bg-allow/[0.04]" },
};
const SUMMARY: Level[] = ["critical", "high", "warning", "unverified", "ok"];

export function Checker({ chains }: { chains: ChainOpt[] }) {
  const [chainId, setChainId] = useState(chains[0]!.id);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);

  // Shareable links: /check?chain=<id>&address=<0x…> fills the form and runs the check once.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const c = Number(q.get("chain")), a = q.get("address")?.trim() ?? "";
    if (chains.some((x) => x.id === c) && /^0x[0-9a-fA-F]{40}$/.test(a)) { setChainId(c); setAddress(a); void run(c, a); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const a = address.trim();
    window.history.replaceState(null, "", `/check?chain=${chainId}&address=${a}`);
    await run(chainId, a);
  }

  async function run(chainId: number, address: string) {
    setBusy(true); setError(null); setReport(null);
    try {
      const r = await fetch("/api/safe-check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chainId, address }) });
      const body = await r.json().catch(() => null);
      if (!r.ok) setError(body?.error ?? "Something went wrong, so nothing was verified.");
      else setReport(body as Report);
    } catch {
      setError("The checker can't be reached, so nothing was verified.");
    } finally {
      setBusy(false);
    }
  }

  const field = "w-full rounded-xl border border-gold/20 bg-ink-2 px-4 py-3 text-bone outline-none transition focus:border-gold/70";
  return (
    <>
      <form onSubmit={submit} className="panel mt-12 grid gap-4 p-5 sm:grid-cols-[13rem_1fr_auto] sm:items-end sm:p-6">
        <label className="grid gap-2 text-sm">
          <span className="text-muted">Chain</span>
          <select value={chainId} onChange={(e) => setChainId(Number(e.target.value))} className={field}>
            <optgroup label="Mainnets">{chains.filter((c) => !c.testnet).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
            <optgroup label="Testnets">{chains.filter((c) => c.testnet).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
          </select>
        </label>
        <label className="grid gap-2 text-sm">
          <span className="text-muted">Safe address</span>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off"
            className={`${field} font-mono text-sm`} required pattern="^\s*0x[0-9a-fA-F]{40}\s*$" title="0x followed by 40 hex characters" />
        </label>
        <button type="submit" disabled={busy} className="rounded-xl bg-gold px-6 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft disabled:cursor-wait disabled:opacity-60">
          {busy ? "Checking…" : "Check"}
        </button>
      </form>

      <div aria-live="polite">
        {error && <p className="mt-6 rounded-xl border border-block/40 bg-block/[0.07] px-5 py-4 text-sm text-bone">{error}</p>}
        {report && <ReportView r={report} />}
      </div>

      <p className="mt-10 text-xs leading-relaxed text-faint">
        This checks a Safe's on-chain setup only. It can't see how owners store their keys, whether a device or wallet app is compromised, phishing, token approvals or past transactions. It is not an audit.
      </p>
    </>
  );
}

function ReportView({ r }: { r: Report }) {
  const count = (l: Level) => r.findings.filter((f) => f.level === l).length;
  const link = (a: string) => `${r.chain.explorer}/address/${a}`;
  const f = r.facts;
  return (
    <div className="mt-10 grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs text-faint">{r.chain.name} · block {Number(r.block).toLocaleString("en-US")}</p>
          <a href={link(r.address)} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-sm text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">{r.address}</a>
        </div>
        {r.isSafe && (
          <ul className="flex flex-wrap gap-2">
            {SUMMARY.map((l) => count(l) > 0 && <li key={l} className={`rounded-full px-3 py-1 text-xs font-semibold ${LEVEL[l].badge}`}>{count(l)} {LEVEL[l].label}</li>)}
          </ul>
        )}
      </div>

      <ul className="grid gap-3">
        {r.findings.map((x, i) => (
          <li key={i} className={`rounded-xl border p-4 ${LEVEL[x.level].ring}`}>
            <div className="flex flex-wrap items-center gap-3">
              <span className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ${LEVEL[x.level].badge}`}>{LEVEL[x.level].label}</span>
              <span className="font-medium text-bone">{x.title}</span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted">{x.detail}</p>
          </li>
        ))}
      </ul>

      {r.isSafe && f.version && (
        <div className="panel p-5 sm:p-6">
          <h2 className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">What the chain says</h2>
          <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted">Implementation</dt><dd className="text-bone">{f.singletonType} · <a className="font-mono text-xs text-gold-soft hover:text-gold" href={link(f.singleton!)} target="_blank" rel="noopener noreferrer">{f.singleton}</a></dd>
            <dt className="text-muted">Threshold</dt><dd className="text-bone">{f.threshold} of {f.owners?.length ?? "?"}</dd>
            <dt className="text-muted">Owners</dt>
            <dd className="grid gap-1">{f.owners ? f.owners.map((o) => <span key={o.address} className="break-all"><a className="font-mono text-xs text-gold-soft hover:text-gold" href={link(o.address)} target="_blank" rel="noopener noreferrer">{o.address}</a> <span className="text-xs text-faint">· {o.kind}</span></span>) : <span className="text-faint">couldn't verify</span>}</dd>
            <dt className="text-muted">Modules</dt>
            <dd className="grid gap-1">{f.modules === null ? <span className="text-faint">couldn't verify</span> : f.modules.length === 0 ? <span className="text-bone">none</span> : f.modules.map((m) => <a key={m} className="break-all font-mono text-xs text-gold-soft hover:text-gold" href={link(m)} target="_blank" rel="noopener noreferrer">{m}</a>)}</dd>
            <dt className="text-muted">Guard</dt><dd>{f.guard ? <a className="break-all font-mono text-xs text-gold-soft hover:text-gold" href={link(f.guard)} target="_blank" rel="noopener noreferrer">{f.guard}</a> : <span className="text-bone">none</span>}</dd>
            <dt className="text-muted">Fallback handler</dt><dd>{f.fallbackHandler ? <><a className="break-all font-mono text-xs text-gold-soft hover:text-gold" href={link(f.fallbackHandler)} target="_blank" rel="noopener noreferrer">{f.fallbackHandler}</a>{f.fallbackHandlerName && <span className="text-xs text-faint"> · {f.fallbackHandlerName}</span>}</> : <span className="text-bone">none</span>}</dd>
            <dt className="text-muted">Transactions so far</dt><dd className="text-bone">{f.nonce}</dd>
            <dt className="text-muted">Balance</dt><dd className="text-bone">{f.balance} <span className="text-xs text-faint">(native coin only)</span></dd>
          </dl>
        </div>
      )}

      {r.isSafe && (r.chain.id === 8453 || r.chain.id === 1) && (
        <div className="panel flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
          <p className="max-w-xl text-sm text-muted">Want to know when a risky transaction happens on this Safe? <span className="text-bone">Get a Telegram message from Gorget's live tracker.</span></p>
          <a href={`/alerts?chain=${r.chain.id === 1 ? "ethereum" : "base"}&address=${r.address}`} className="rounded-full border border-gold/40 px-5 py-2.5 text-sm text-gold-soft hover:border-gold hover:text-gold">Get alerts</a>
        </div>
      )}

      {r.isSafe && !r.findings.some((x) => x.level === "critical") && !r.facts.guard && (
        <div className="panel flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
          <p className="max-w-xl text-sm text-muted">This Safe has no guard: whatever enough owners sign will execute, including a disguised transaction. <span className="text-bone">That's the gap Gorget closes.</span></p>
          <a href="/#how" className="rounded-full border border-gold/40 px-5 py-2.5 text-sm text-gold-soft hover:border-gold hover:text-gold">How Gorget works</a>
        </div>
      )}
    </div>
  );
}
