"use client";
// Display pieces for the Gorget demo page. All data comes from the demo runner via /api/*; nothing here is
// hard-coded except labels and explanations (speeds, balances and decisions are always live).
import type { ReactNode } from "react";

export type Reason = { rule: string; message: string };
export type Step = {
  label: string;
  decision?: "allow" | "block" | "cosign" | "refuse" | "unreachable";
  rules?: string[];
  reasons?: Reason[];
  latencyMs?: { decision?: number; approvalConfirmed?: number | null; total?: number };
  simulation?: { outflowUsd: string | null; reverted: boolean; revertReason: string | null; balanceChanges: { token: string; address: string; delta: string }[]; configChanges: Record<string, boolean> };
  approval?: { txHash: string; url: string | null } | null;
  onchain?: { status: "success" | "reverted"; reason: string | null; txHash: string; url: string | null };
  note?: string;
};
export type RunResult = { id: string; title: string; network: string; verdict: string; steps: Step[]; at: string; durationMs: number };
export type Scenario = { id: string; title: string; attempt: string; expected: string; group: "treasury" | "agent"; network: string };

export const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
export const ms = (v?: number | null) => (v === undefined || v === null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);

export function Card({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Ext({ href, children }: { href?: string | null; children: ReactNode }) {
  if (!href) return <span>{children}</span>;
  return <a className="text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

export function NetworkTag({ network }: { network: string }) {
  const pub = network === "Base Sepolia";
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${pub ? "bg-blue-50 text-blue-800 ring-1 ring-blue-200" : "bg-amber-50 text-amber-800 ring-1 ring-amber-200"}`}
      title={pub ? "Runs on the public Base Sepolia testnet: real transactions, explorer links." : "Runs on a private copy of the chain (needs the clock moved or Gorget stopped); reset for every visitor."}>
      {pub ? "Base Sepolia" : network}
    </span>
  );
}

export function Decision({ d }: { d?: Step["decision"] }) {
  if (!d) return null;
  const map: Record<string, [string, string]> = {
    allow: ["ALLOW", "bg-emerald-600"], cosign: ["CO-SIGNED", "bg-emerald-600"],
    block: ["BLOCK", "bg-red-600"], refuse: ["REFUSED", "bg-red-600"], unreachable: ["GORGET DOWN", "bg-slate-700"],
  };
  const [label, color] = map[d] ?? [d, "bg-slate-500"];
  return <span className={`rounded px-2 py-0.5 text-xs font-bold tracking-wide text-white ${color}`}>{label}</span>;
}

export function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-slate-600"><span>{label}</span><span>{Math.round(pct)}%</span></div>
      <div className="h-2 w-full rounded bg-slate-100"><div className={`h-2 rounded ${pct > 85 ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

const CONFIG_LABELS: Record<string, string> = { singleton: "slot 0 (implementation)", owners: "owners", threshold: "threshold", guard: "guard", modules: "modules", fallbackHandler: "fallback handler" };

export function StepView({ s, i }: { s: Step; i: number }) {
  const changed = s.simulation ? Object.entries(s.simulation.configChanges).filter(([, v]) => v).map(([k]) => CONFIG_LABELS[k] ?? k) : [];
  return (
    <li className="rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-400">{i + 1}</span>
        <span className="font-medium text-slate-900">{s.label}</span>
        <Decision d={s.decision} />
        {s.latencyMs?.decision !== undefined && <span className="text-xs text-slate-500">decided in {ms(s.latencyMs.decision)}</span>}
        {s.latencyMs?.approvalConfirmed ? <span className="text-xs text-slate-500">· approval mined in {ms(s.latencyMs.approvalConfirmed)}</span> : null}
        {s.latencyMs?.total !== undefined && s.latencyMs?.decision === undefined && <span className="text-xs text-slate-500">took {ms(s.latencyMs.total)}</span>}
      </div>
      {s.reasons && s.reasons.length > 0 && (
        <ul className="mt-2 space-y-1">
          {s.reasons.map((r, k) => (
            <li key={k} className="text-sm text-red-800"><span className="mono mr-2 rounded bg-red-50 px-1.5 py-0.5 text-xs font-semibold ring-1 ring-red-200">{r.rule}</span>{r.message}</li>
          ))}
        </ul>
      )}
      {s.simulation && (
        <div className="mt-2 text-xs text-slate-600">
          <span className="font-medium text-slate-700">Test drive found:</span>{" "}
          {s.simulation.reverted ? `the transaction would fail (${s.simulation.revertReason ?? "reverted"}). ` : ""}
          {s.simulation.outflowUsd ? `outflow ${s.simulation.outflowUsd}. ` : ""}
          {changed.length ? <span className="font-semibold text-red-700">Changes the Safe's {changed.join(", ")}!</span> : "No Safe settings change."}
          {s.simulation.balanceChanges.length > 0 && (
            <span> Money moves: {s.simulation.balanceChanges.map((b) => `${short(b.address)} ${b.delta.startsWith("-") ? "−" : "+"}${fmtUnits(b.delta)} ${b.token}`).join(", ")}.</span>
          )}
        </div>
      )}
      {s.approval && <div className="mt-1 text-xs text-slate-600">Gorget's approval written on-chain: <Ext href={s.approval.url}>{short(s.approval.txHash)}</Ext></div>}
      {s.onchain && (
        <div className={`mt-1 text-xs ${s.onchain.status === "success" ? "text-emerald-800" : "text-red-800"}`}>
          On-chain: {s.onchain.status === "success" ? "executed" : `refused (${s.onchain.reason ?? "reverted"})`} · <Ext href={s.onchain.url}>{short(s.onchain.txHash)}</Ext>
        </div>
      )}
      {s.note && <div className="mt-1 text-xs text-slate-600">{s.note}</div>}
    </li>
  );
}

function fmtUnits(delta: string) {
  const v = delta.replace("-", "");
  if (v.length <= 6) return `0.${v.padStart(6, "0")}`.replace(/0+$/, "").replace(/\.$/, "");
  const whole = v.slice(0, -6), frac = v.slice(-6).replace(/0+$/, "");
  return `${Number(whole).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

export function HowItWorks() {
  const box = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-center text-xs";
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Treasury (Safe) payments</h3>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className={box}>Owners sign</div><span>→</span>
          <div className={box}>Gorget test-drives it on a copy of the chain</div><span>→</span>
          <div className={box}>Rules R0–R12</div><span>→</span>
          <div className={`${box} border-emerald-400`}>ALLOW: approval on-chain</div><span>or</span>
          <div className={`${box} border-red-400`}>BLOCK: no approval</div>
        </div>
        <p className="mt-2 text-xs text-slate-600">The Safe's <b>guard</b> contract refuses any transaction Gorget didn't approve, even if every owner signed it. That still holds if the wallet's web app is hacked (the Bybit case).</p>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">AI-agent payments (x402)</h3>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className={box}>Agent signs a USDC payment</div><span>→</span>
          <div className={box}>Gorget checks rules AR1–AR10 (and the price, itself)</div><span>→</span>
          <div className={`${box} border-emerald-400`}>co-signs</div><span>or</span>
          <div className={`${box} border-red-400`}>refuses</div>
        </div>
        <p className="mt-2 text-xs text-slate-600">The agent's wallet only accepts payments signed by <b>both</b> the agent and Gorget, so a hacked or prompt-injected agent cannot pay alone.</p>
      </div>
    </div>
  );
}

export function HonestLimits() {
  const items = [
    "Gorget's approver and co-signer keys can approve anything they are asked to; production needs hardware key storage and on-chain hard limits as a second layer.",
    "There is a short gap between the test drive and execution; approvals expire after 5 minutes to keep it small.",
    "Safe modules bypass the guard in Safe v1.4.1; Gorget blocks adding modules.",
    "The rules run off-chain: a compromised Gorget server weakens them. The timelocked emergency exit and short approval lifetimes limit the damage.",
    "AI-agent limits are enforced by Gorget's co-signature; the only hard on-chain limit is the agent wallet's balance, so keep it small.",
    "Speed: on the public testnet a decision currently takes several seconds, because the test drive fetches chain data over the internet piece by piece. Faster fetching is the next work item; on a local copy it takes milliseconds.",
    "This is a demo on Base Sepolia with test money only.",
  ];
  return <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>;
}
