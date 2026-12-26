// Page sections, top to bottom. Every number on this page is a fact about Gorget or a public fact (sources noted).
import type { ReactNode } from "react";
import { AgentArt, EnforceArt, HeroCard, RulesArt, SimArt } from "./art";
import { Logo } from "./Logo";

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="mb-4 font-mono text-xs uppercase tracking-[0.22em] text-gold">{children}</p>;
}
function H2({ children }: { children: ReactNode }) {
  return <h2 className="font-display text-4xl leading-[1.1] font-medium tracking-tight text-bone sm:text-5xl">{children}</h2>;
}
function Btn({ href, children, primary }: { href: string; children: ReactNode; primary?: boolean }) {
  return primary ? (
    <a href={href} className="inline-flex items-center gap-2 rounded-full bg-gold px-6 py-3 text-sm font-semibold text-ink shadow-[0_0_40px_-8px_rgb(212_175_55/0.6)] transition hover:bg-gold-soft">{children}</a>
  ) : (
    <a href={href} className="inline-flex items-center gap-2 rounded-full border border-gold/30 px-6 py-3 text-sm font-medium text-bone transition hover:border-gold/70 hover:text-gold-soft">{children}</a>
  );
}
const Arrow = () => <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg>;

export function Hero() {
  return (
    <section id="top" className="relative overflow-hidden">
      <div className="bg-grid absolute inset-0 -z-10" aria-hidden="true" />
      <div className="glow absolute left-1/2 top-[-12rem] -z-10 h-[34rem] w-[60rem] -translate-x-1/2 opacity-70" aria-hidden="true" />
      <div className="mx-auto grid max-w-7xl items-center gap-16 px-6 pb-24 pt-20 lg:grid-cols-[1.1fr_1fr] lg:pt-28">
        <div>
          <p className="rise inline-flex items-center gap-2 rounded-full border border-gold/25 bg-gold/[0.04] px-3.5 py-1.5 text-xs text-gold-soft">
            Pre-execution firewall for Safe treasuries and AI agents
          </p>
          <h1 className="rise rise-2 mt-7 font-display text-5xl leading-[1.04] font-medium tracking-tight text-bone sm:text-6xl lg:text-7xl">
            Nothing leaves your treasury until it's <em className="text-gilt font-normal">proven safe.</em>
          </h1>
          <p className="rise rise-3 mt-7 max-w-xl text-lg leading-relaxed text-muted">
            Gorget test-drives every transaction on a copy of the chain, checks what it actually does against your hard rules, and enforces the verdict on-chain, even when every signer was fooled.
          </p>
          <div className="rise rise-4 mt-10 flex flex-wrap gap-4">
            <Btn href="#how" primary>See how it works <Arrow /></Btn>
            <Btn href="#product">Explore the product</Btn>
          </div>
        </div>
        <div className="rise rise-3"><HeroCard /></div>
      </div>
    </section>
  );
}

export function BuiltFor() {
  const items = ["Safe{Wallet} multisigs", "Base", "x402 agent payments", "Solidity guard, Foundry-tested", "Rust decision engine"];
  return (
    <section aria-label="Built for" className="border-y border-gold/10 bg-ink-2/60">
      <div className="mx-auto flex max-w-7xl flex-col items-center gap-5 px-6 py-8 md:flex-row md:justify-between">
        <span className="font-mono text-xs uppercase tracking-[0.22em] text-faint">Built for</span>
        <ul className="flex flex-wrap items-center justify-center gap-x-10 gap-y-3">
          {items.map((t) => <li key={t} className="text-sm text-bone/70">{t}</li>)}
        </ul>
      </div>
    </section>
  );
}

export function Highlight() {
  return (
    <section className="mx-auto max-w-7xl px-6 py-24">
      <div className="panel relative overflow-hidden px-8 py-12 sm:px-14">
        <div className="glow absolute -right-24 -top-24 -z-10 h-80 w-80" aria-hidden="true" />
        <Eyebrow>Case study · 21 February 2025</Eyebrow>
        <p className="max-w-4xl font-display text-3xl leading-snug text-bone sm:text-4xl">
          About <span className="text-gilt">$1.5 billion</span> left a multisig whose signers approved what their screen called a routine transfer.
        </p>
        <p className="mt-6 max-w-3xl leading-relaxed text-muted">
          In the Bybit hack, tampered wallet software showed a normal payment. What was signed was a delegatecall that rewrote the Safe's core pointer and handed the wallet to the attacker. Every signature was genuine. We rebuilt the attack with our own contracts on Base Sepolia. Gorget blocks it with two independent rules, and the Safe refuses to execute it.
        </p>
        <a href="#how" className="mt-8 inline-flex items-center gap-2 text-sm font-medium text-gold-soft hover:text-gold">How Gorget catches it <Arrow /></a>
      </div>
    </section>
  );
}

const icons: Record<string, ReactNode> = {
  firewall: <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3zM9 12l2 2 4-4" />,
  spend: <path d="M4 16a8 8 0 1116 0M12 16l4-5M8 20h8" />,
  guard: <path d="M7 11V8a5 5 0 0110 0v3M6 11h12v9H6zM12 15v2" />,
  agent: <path d="M8 8h8v8H8zM10 4v4M14 4v4M10 16v4M14 16v4M4 10h4M4 14h4M16 10h4M16 14h4" />,
};

export function Products() {
  const cards = [
    { icon: "firewall", title: "Transaction firewall", body: "Simulates every Safe transaction before it runs and judges the result: balances, recipients, storage. Never the calldata's claims.", who: "For treasury teams" },
    { icon: "spend", title: "Spend guard", body: "Per-transaction and daily caps, velocity limits, and allowlists for recipients and token spenders, in one policy per Safe.", who: "For finance and ops" },
    { icon: "guard", title: "On-chain Guard", body: "A small Safe Guard contract refuses any transaction Gorget didn't approve. Approvals are single-use and expire within minutes.", who: "For security leads" },
    { icon: "agent", title: "Agent co-signer", body: "AI agents pay over x402 from a 2-of-2 wallet. Gorget co-signs only the payments that pass its rules.", who: "For teams running agents" },
  ];
  return (
    <section id="product" className="mx-auto max-w-7xl px-6 py-24">
      <div className="mx-auto max-w-3xl text-center">
        <Eyebrow>The platform</Eyebrow>
        <H2>One firewall for every way money leaves.</H2>
        <p className="mt-5 text-lg text-muted">Signers, scripts and agents all pass through the same hard rules, enforced where they can't be clicked past.</p>
      </div>
      <div className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <article key={c.title} className="panel panel-hover flex flex-col p-6">
            <span className="grid h-11 w-11 place-items-center rounded-xl border border-gold/30 bg-gold/[0.06]">
              <svg viewBox="0 0 24 24" className="h-5 w-5 text-gold" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[c.icon]}</svg>
            </span>
            <h3 className="mt-6 font-display text-xl text-bone">{c.title}</h3>
            <p className="mt-3 flex-1 text-sm leading-relaxed text-muted">{c.body}</p>
            <p className="mt-6 font-mono text-[11px] uppercase tracking-[0.18em] text-gold/80">{c.who}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

export function HowItWorks() {
  const rows = [
    { n: "01", title: "Test drive", lead: "See what a transaction does before it does it.", body: "Gorget replays the transaction on a private copy of the current chain, with the Safe's real code and real state. It records every token movement, every ETH transfer and every storage change. What the signers' screen claimed doesn't matter.", art: <SimArt /> },
    { n: "02", title: "Hard rules", lead: "Rules, not risk scores.", body: "The result is checked against your policy. Every rule must pass, and every failing reason is reported in plain words. If anything is unclear, errors or times out, the answer is block. Gorget fails closed.", art: <RulesArt /> },
    { n: "03", title: "On-chain enforcement", lead: "A verdict the Safe itself obeys.", body: "When a transaction passes, Gorget writes a single-use approval for that exact transaction to its guard contract. When it fails, nothing is written, and the Safe's guard reverts the transaction, whatever the signatures say.", art: <EnforceArt /> },
  ];
  return (
    <section id="how" className="relative py-24">
      <div className="mx-auto max-w-7xl px-6">
        <div className="max-w-3xl">
          <Eyebrow>How it works</Eyebrow>
          <H2>Simulate. Judge. Enforce.</H2>
        </div>
        <div className="mt-20 grid gap-28">
          {rows.map((r, i) => (
            <div key={r.n} className="grid items-center gap-12 lg:grid-cols-2">
              <div className={i % 2 ? "lg:order-2" : ""}>
                <span className="font-mono text-sm text-gold">{r.n}</span>
                <h3 className="mt-3 font-display text-3xl text-bone sm:text-4xl">{r.title}</h3>
                <p className="mt-3 text-lg text-gold-soft/90">{r.lead}</p>
                <p className="mt-5 max-w-xl leading-relaxed text-muted">{r.body}</p>
              </div>
              <div className={i % 2 ? "lg:order-1" : ""}>{r.art}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Stats() {
  // ≈ $1.5B: Bybit, 21 Feb 2025 (public reporting, ~$1.4–1.5B). The rest are counts from this repository.
  const stats = [
    { v: "≈ $1.5B", l: "lost in the Bybit hack to a disguised multisig transaction" },
    { v: "13", l: "treasury rules checked on every Safe transaction" },
    { v: "10", l: "rules checked before an agent payment is co-signed" },
    { v: "18", l: "attack and control scenarios run end to end on Base Sepolia and a local fork" },
  ];
  return (
    <section aria-label="Gorget in numbers" className="border-y border-gold/10 bg-ink-2/60">
      <dl className="mx-auto grid max-w-7xl gap-px bg-gold/10 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.v} className="bg-ink-2 px-8 py-12">
            <dt className="sr-only">{s.l}</dt>
            <dd className="font-display text-5xl text-gilt">{s.v}</dd>
            <dd className="mt-3 text-sm leading-relaxed text-muted">{s.l}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Agents() {
  return (
    <section id="agents" className="mx-auto max-w-7xl px-6 py-24">
      <div className="grid items-center gap-14 lg:grid-cols-2">
        <div>
          <Eyebrow>AI agents</Eyebrow>
          <H2>Agents can be talked into anything. <em className="text-gilt font-normal">Their wallet can't.</em></H2>
          <p className="mt-6 leading-relaxed text-muted">
            A prompt-injected agent will happily pay an attacker, and an agent that can reach its own spending limits can raise them. So Gorget keeps the limits outside the agent's reach.
          </p>
          <p className="mt-4 leading-relaxed text-muted">
            The agent pays over x402 from a small contract wallet that accepts a payment only when <span className="text-bone">both</span> the agent and Gorget have signed it. Before co-signing, Gorget fetches the merchant's price itself and checks the payment against the agent's caps and allowlists. Funds in the wallet can only ever return to your Safe.
          </p>
          <ul className="mt-8 grid gap-3 text-sm sm:grid-cols-2">
            {["Works with standard x402 merchants", "Unsettled payments count against the limits", "No way to move funds alone, for either key", "Top-ups pass through the Safe's own guard"].map((t) => (
              <li key={t} className="flex items-start gap-3 text-bone/85"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-gold" />{t}</li>
            ))}
          </ul>
        </div>
        <AgentArt />
      </div>
    </section>
  );
}

export function WarnVsEnforce() {
  const rows: [string, string, string][] = [
    ["Where the decision happens", "In the signer's interface", "Inside the Safe, at execution"],
    ["A fooled or rushed signer", "Can click past the warning", "Can't: no approval, no execution"],
    ["Wallet front-end is compromised", "The warning can be hidden or faked", "The on-chain guard still checks"],
    ["The checking service is down", "Transactions proceed unchecked", "Fails closed: nothing executes"],
    ["Owners need to leave", "Not applicable", "Timelocked exit, with an alarm"],
  ];
  return (
    <section id="security" className="mx-auto max-w-7xl px-6 py-24">
      <div className="max-w-3xl">
        <Eyebrow>Security model</Eyebrow>
        <H2>Warnings inform. <em className="text-gilt font-normal">Guards enforce.</em></H2>
        <p className="mt-5 text-lg text-muted">Transaction scanners that warn are valuable, and Gorget works alongside them. The difference is what happens when the warning is wrong, hidden or ignored.</p>
      </div>
      <div className="panel mt-14 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-gold/15">
              <th scope="col" className="px-6 py-5 font-normal text-faint"><span className="sr-only">Situation</span></th>
              <th scope="col" className="px-6 py-5 font-medium text-muted">Warning-only layer</th>
              <th scope="col" className="px-6 py-5 font-display text-base text-gold-soft">Gorget</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, a, b]) => (
              <tr key={k} className="border-b border-white/5 last:border-0">
                <th scope="row" className="px-6 py-5 font-normal text-bone">{k}</th>
                <td className="px-6 py-5 text-muted">{a}</td>
                <td className="px-6 py-5 text-bone">{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Faq() {
  const qa: [string, string][] = [
    ["Is Gorget live on mainnet?", "Not yet. Gorget is a working prototype on the Base Sepolia testnet, with test funds only."],
    ["What if Gorget goes down?", "Transactions stop rather than slip through. Gorget fails closed. The Safe's owners can still remove the guard through a timelocked exit, and starting that timer raises an alarm."],
    ["How fast is a decision?", "The target is under 200 ms. On a local copy of the chain it already takes milliseconds. Against the public testnet it currently takes seconds, because chain data is fetched over the internet, and that's the next thing we're optimising."],
    ["What about Safe modules?", "In Safe v1.4.1, modules bypass transaction guards. Gorget blocks enabling new modules, so that path stays closed."],
  ];
  return (
    <section aria-labelledby="faq-title" className="mx-auto max-w-4xl px-6 pb-24">
      <h2 id="faq-title" className="font-display text-3xl text-bone">Honest answers</h2>
      <div className="mt-8 divide-y divide-gold/10 border-y border-gold/10">
        {qa.map(([q, a]) => (
          <details key={q} className="group py-5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-bone marker:hidden">
              <span>{q}</span>
              <span className="text-gold transition-transform group-open:rotate-45" aria-hidden="true">+</span>
            </summary>
            <p className="mt-3 leading-relaxed text-muted">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function ClosingCta() {
  return (
    <section className="relative overflow-hidden border-t border-gold/10">
      <div className="glow absolute left-1/2 top-1/2 -z-10 h-[28rem] w-[50rem] -translate-x-1/2 -translate-y-1/2 opacity-60" aria-hidden="true" />
      <div className="mx-auto max-w-4xl px-6 py-28 text-center">
        <h2 className="font-display text-4xl leading-tight text-bone sm:text-6xl">Signers can be fooled. <br className="hidden sm:block" /><em className="text-gilt font-normal">Your treasury shouldn't be.</em></h2>
        <div className="mt-10 flex flex-wrap justify-center gap-4"><Btn href="/check" primary>Check your Safe, free <Arrow /></Btn><Btn href="#how">See how it works</Btn></div>
      </div>
    </section>
  );
}

export function Footer() {
  const cols: [string, [string, string][]][] = [
    ["Product", [["Transaction firewall", "/#product"], ["Spend guard", "/#product"], ["On-chain Guard", "/#how"], ["Agent co-signer", "/#agents"]]],
    ["Learn", [["Check your Safe", "/check"], ["Live Safe tracker", "/tracker"], ["How it works", "/#how"], ["Security model", "/#security"], ["Honest answers", "/#faq-title"]]],
  ];
  return (
    <footer className="border-t border-gold/10 bg-ink-2/60">
      <div className="mx-auto grid max-w-7xl gap-12 px-6 py-16 md:grid-cols-[2fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted">The pre-execution transaction firewall and spend guard for Safe treasuries and AI agents.</p>
          <p className="mt-6 inline-flex items-center gap-2 rounded-full border border-gold/20 px-3 py-1 text-xs text-muted"><span className="h-1.5 w-1.5 rounded-full bg-gold" />Prototype · Base Sepolia testnet · test funds only</p>
        </div>
        {cols.map(([h, links]) => (
          <div key={h}>
            <h3 className="font-mono text-xs uppercase tracking-[0.2em] text-faint">{h}</h3>
            <ul className="mt-5 grid gap-3 text-sm">
              {links.map(([t, href]) => <li key={t}><a href={href} className="text-muted hover:text-gold-soft">{t}</a></li>)}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/5">
        <p className="mx-auto max-w-7xl px-6 py-6 text-xs text-faint">© 2026 Gorget. Safe{"{Wallet}"}, Base and x402 belong to their respective owners; mentioned here only to describe compatibility.</p>
      </div>
    </footer>
  );
}
