// Illustrations for the marketing site, drawn in code. They show how Gorget behaves; they never show speed
// numbers (all real measurements live in the live demo, which measures them).
import type { ReactNode } from "react";

const Tick = () => (
  <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-allow" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
);
const Cross = () => (
  <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-block" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
);

function Frame({ title, children, tag }: { title: string; children: ReactNode; tag?: ReactNode }) {
  return (
    <div className="panel relative overflow-hidden p-5 sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">{title}</span>
        {tag}
      </div>
      {children}
    </div>
  );
}

/** Hero: a Bybit-style disguised transaction, as Gorget sees it. */
export function HeroCard() {
  const rules: [string, string, boolean][] = [
    ["R0", "Gas and refund fields are clean", true],
    ["R1", "Transaction runs without reverting", true],
    ["R2", "Delegatecall target is allowlisted", false],
    ["R3", "Safe implementation (slot 0) untouched", false],
    ["R6", "Every recipient is allowlisted", true],
    ["R7", "Within the per-transaction cap", true],
  ];
  return (
    <div className="relative">
      <div className="glow absolute -inset-10 -z-10" />
      <Frame
        title="Safe transaction · 2 of 3 signed"
        tag={<span className="rounded-md bg-block/15 px-2 py-0.5 font-mono text-[11px] font-semibold tracking-wider text-block ring-1 ring-block/40">BLOCK</span>}
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-gold/10 to-transparent scan" aria-hidden="true" />
        <dl className="grid gap-3 text-sm">
          <div className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
            <dt className="text-xs text-faint">What the signers' screen showed</dt>
            <dd className="mt-1 text-bone">Routine transfer to the warm wallet</dd>
          </div>
          <div className="rounded-lg border border-block/25 bg-block/[0.06] p-3">
            <dt className="text-xs text-faint">What the test drive found</dt>
            <dd className="mt-1 text-bone">Delegatecall into an unknown contract that <span className="text-block">rewrites the Safe's slot 0</span></dd>
          </div>
        </dl>
        <ul className="mt-4 grid gap-2">
          {rules.map(([id, text, ok]) => (
            <li key={id} className="flex items-center gap-3 text-sm">
              {ok ? <Tick /> : <Cross />}
              <span className="w-8 font-mono text-xs text-gold">{id}</span>
              <span className={ok ? "text-muted" : "text-bone"}>{text}</span>
            </li>
          ))}
        </ul>
        <div className="mt-5 hairline" />
        <p className="mt-4 text-xs leading-relaxed text-muted">
          No approval is issued, so the Safe's on-chain guard <span className="text-bone">refuses to execute</span>, even with every signature in place.
        </p>
      </Frame>
    </div>
  );
}

/** 01 Test drive: before/after on a private copy of the chain. */
export function SimArt() {
  const rows: [string, string, "ok" | "move"][] = [
    ["USDC", "−8,000 → Designer (allowlisted)", "move"],
    ["Owners", "unchanged", "ok"],
    ["Threshold", "unchanged", "ok"],
    ["Slot 0", "unchanged", "ok"],
    ["Guard · modules", "unchanged", "ok"],
    ["Nonce", "+1 (the only allowed change)", "ok"],
  ];
  return (
    <Frame title="Private copy of the chain" tag={<span className="font-mono text-[11px] text-gold">state diff</span>}>
      <div className="mb-4 flex items-center gap-3 text-xs text-muted">
        <span className="rounded-md border border-white/10 px-2 py-1">Live chain</span>
        <span className="h-px flex-1 bg-gradient-to-r from-gold/60 to-gold/10" />
        <span className="rounded-md border border-gold/40 px-2 py-1 text-gold-soft">Forked copy</span>
      </div>
      <ul className="divide-y divide-white/5 text-sm">
        {rows.map(([k, v, t]) => (
          <li key={k} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-muted">{k}</span>
            <span className={`text-right font-mono text-xs ${t === "move" ? "text-gold-soft" : "text-bone/80"}`}>{v}</span>
          </li>
        ))}
      </ul>
    </Frame>
  );
}

/** 02 Hard rules: the treasury rule set. */
export const TREASURY_RULES: [string, string][] = [
  ["R0", "Clean gas, refund and nonce fields"],
  ["R1", "Must not revert"],
  ["R2", "Delegatecall only to allowlisted code"],
  ["R3", "Implementation (slot 0) untouched"],
  ["R4", "Owners and threshold untouched"],
  ["R5", "Guard, modules, fallback untouched"],
  ["R6", "Recipients allowlisted"],
  ["R7", "Per-transaction cap"],
  ["R8", "Daily cap"],
  ["R9", "Velocity limit"],
  ["R10", "No token approvals to strangers"],
  ["R11", "Gorget's guard can't be tampered with"],
  ["R12", "Only traceable ETH payments"],
];

export function RulesArt() {
  return (
    <Frame title="Treasury policy" tag={<span className="font-mono text-[11px] text-gold">13 rules · all must pass</span>}>
      <ul className="grid gap-2 sm:grid-cols-2">
        {TREASURY_RULES.map(([id, t]) => (
          <li key={id} className="flex items-center gap-2.5 rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2 text-xs">
            <span className="w-7 font-mono text-gold">{id}</span>
            <span className="text-bone/85">{t}</span>
          </li>
        ))}
      </ul>
    </Frame>
  );
}

/** 03 Enforcement: the on-chain guard's decision. */
export function EnforceArt() {
  return (
    <Frame title="Inside the Safe, at execution">
      <ol className="relative grid gap-3 text-sm">
        <li className="rounded-lg border border-white/10 bg-white/[0.02] p-3"><span className="text-faint">1 ·</span> Owners sign (2 of 3)</li>
        <li className="rounded-lg border border-gold/35 bg-gold/[0.05] p-3">
          <span className="text-faint">2 ·</span> Guard looks up Gorget's approval for <span className="text-gold-soft">this exact transaction hash</span>
          <div className="mt-1 text-xs text-muted">single use · expires within minutes · only Gorget's key can write it</div>
        </li>
        <li className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-allow/30 bg-allow/[0.06] p-3"><div className="flex items-center gap-2"><Tick /><span>Approved</span></div><div className="mt-1 text-xs text-muted">executes, approval is consumed</div></div>
          <div className="rounded-lg border border-block/30 bg-block/[0.06] p-3"><div className="flex items-center gap-2"><Cross /><span>No approval</span></div><div className="mt-1 font-mono text-xs text-muted">reverts · NotApproved</div></div>
        </li>
      </ol>
    </Frame>
  );
}

/** AI agents: the 2-of-2 agent wallet. */
export function AgentArt() {
  return (
    <Frame title="Agent wallet · 2 of 2" tag={<span className="font-mono text-[11px] text-gold">x402 · USDC</span>}>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3 text-center">Agent's signature</div>
        <div className="rounded-lg border border-gold/40 bg-gold/[0.05] p-3 text-center text-gold-soft">Gorget's co-signature</div>
      </div>
      <div className="mx-auto my-2 h-6 w-px bg-gradient-to-b from-gold/60 to-gold/10" />
      <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3 text-center text-sm">Both present → USDC pays the merchant</div>
      <div className="mt-4 hairline" />
      <ul className="mt-4 grid gap-2 text-sm">
        {[
          "Merchant not on the allowlist",
          "Price differs from the merchant's real quote",
          "Over the per-payment, hourly or daily limit",
          "Disguised token permit instead of a payment",
          "Validity window too long",
        ].map((t) => (
          <li key={t} className="flex items-center gap-3"><Cross /><span className="text-muted">{t}</span></li>
        ))}
      </ul>
    </Frame>
  );
}
