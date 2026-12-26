import type { Metadata } from "next";
import { Nav } from "../ui/Nav";
import { Footer } from "../ui/sections";
import { loadTracker } from "@/lib/tracker";
import { TrackerView } from "./TrackerView";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live Safe tracker · Gorget",
  description: "Gorget's rules applied to real Safe transactions on Base and Ethereum, read-only: what a firewall would have stopped or asked about.",
};

export default async function TrackerPage() {
  const initial = await loadTracker();
  return (
    <>
      <Nav />
      <main className="relative overflow-hidden">
        <div className="bg-grid absolute inset-x-0 top-0 -z-10 h-[36rem]" aria-hidden="true" />
        <div className="glow absolute left-1/2 top-[-14rem] -z-10 h-[30rem] w-[56rem] -translate-x-1/2 opacity-60" aria-hidden="true" />
        <section className="mx-auto max-w-6xl px-6 pb-24 pt-20">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.22em] text-gold">Read-only · Base &amp; Ethereum mainnet</p>
          <h1 className="font-display text-5xl leading-[1.05] font-medium tracking-tight text-bone sm:text-6xl">Live Safe <em className="text-gilt font-normal">tracker.</em></h1>
          <p className="mt-6 max-w-3xl text-lg leading-relaxed text-muted">
            Gorget reads every transaction executed by a genuine Safe on Base and Ethereum and checks it against its rules, the same rules its firewall enforces before execution. Each flag below is something Gorget would have blocked or held for approval. Nothing is signed or sent.
          </p>
          <p className="mt-4 text-sm text-muted">
            Own a Safe? <a href="/alerts" className="text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">Get a Telegram alert</a> when one of its transactions is flagged.
          </p>
          <TrackerView initial={initial} />
        </section>
      </main>
      <Footer />
    </>
  );
}
