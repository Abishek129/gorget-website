import type { Metadata } from "next";
import { Nav } from "../ui/Nav";
import { Footer } from "../ui/sections";
import { CHAINS } from "@/lib/chains";
import { Checker } from "./Checker";

export const metadata: Metadata = {
  title: "Check your Safe · Gorget",
  description: "A free, read-only risk report on any Safe's setup: implementation, owners and threshold, modules, guard and fallback handler.",
};

export default function CheckPage() {
  const chains = CHAINS.map(({ id, name, testnet }) => ({ id, name, testnet: !!testnet }));
  return (
    <>
      <Nav />
      <main className="relative overflow-hidden">
        <div className="bg-grid absolute inset-x-0 top-0 -z-10 h-[36rem]" aria-hidden="true" />
        <div className="glow absolute left-1/2 top-[-14rem] -z-10 h-[30rem] w-[56rem] -translate-x-1/2 opacity-60" aria-hidden="true" />
        <section className="mx-auto max-w-4xl px-6 pb-24 pt-20">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.22em] text-gold">Free · read-only</p>
          <h1 className="font-display text-5xl leading-[1.05] font-medium tracking-tight text-bone sm:text-6xl">Check your <em className="text-gilt font-normal">Safe.</em></h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted">
            Pick a chain and paste a Safe address. Gorget reads the Safe's settings straight from the chain and reports the risks in its setup. Nothing is signed or sent, and nothing is stored.
          </p>
          <Checker chains={chains} />
        </section>
      </main>
      <Footer />
    </>
  );
}
