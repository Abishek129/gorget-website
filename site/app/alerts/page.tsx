import type { Metadata } from "next";
import { Nav } from "../ui/Nav";
import { Footer } from "../ui/sections";
import { AlertsForm } from "./AlertsForm";

// Step 46: sign up for Telegram alerts. Nothing is stored here: the page only builds a t.me link. The bot (on the
// tracker PC) saves "this Telegram chat watches this Safe" when the visitor presses Start.
export const dynamic = "force-dynamic"; // the bot name is read at request time, so changing it in Vercel needs no rebuild

export const metadata: Metadata = {
  title: "Telegram alerts for your Safe · Gorget",
  description: "Get a Telegram message when Gorget's live tracker flags a risky transaction on your Safe (Base or Ethereum).",
};

export default function AlertsPage() {
  const raw = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") ?? "";
  const bot = /^[A-Za-z][A-Za-z0-9_]{3,31}bot$/i.test(raw) ? raw : null;
  return (
    <>
      <Nav />
      <main className="relative overflow-hidden">
        <div className="bg-grid absolute inset-x-0 top-0 -z-10 h-[36rem]" aria-hidden="true" />
        <div className="glow absolute left-1/2 top-[-14rem] -z-10 h-[30rem] w-[56rem] -translate-x-1/2 opacity-60" aria-hidden="true" />
        <section className="mx-auto max-w-4xl px-6 pb-24 pt-20">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.22em] text-gold">Free · Telegram</p>
          <h1 className="font-display text-5xl leading-[1.05] font-medium tracking-tight text-bone sm:text-6xl">Alerts for your <em className="text-gilt font-normal">Safe.</em></h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted">
            Gorget's <a href="/tracker" className="text-gold-soft underline decoration-gold/30 underline-offset-4 hover:text-gold">live tracker</a> checks every transaction of genuine Safes on Base and Ethereum. Enter your Safe and you'll get a Telegram message whenever one of its transactions breaks a Gorget rule: an owner change, a delegatecall, a token approval and more.
          </p>
          <AlertsForm bot={bot} />
          <div className="mt-12 grid gap-3 text-sm leading-relaxed text-muted">
            <h2 className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">How it works</h2>
            <ol className="grid list-decimal gap-2 pl-5">
              <li>Pick the network and paste your Safe address.</li>
              <li>Click <span className="text-bone">Open Telegram</span>. Telegram opens the Gorget bot.</li>
              <li>Press <span className="text-bone">Start</span>. That's the whole sign-up: the bot now knows which Safe to watch for you. No phone number or email needed.</li>
              <li>To stop, send <span className="font-mono text-bone">/stop</span> to the bot, or just block it.</li>
            </ol>
          </div>
          <p className="mt-10 text-xs leading-relaxed text-faint">
            Alerts arrive a few minutes after the transaction and only while the Gorget tracker is running. The tracker can't read every transaction (for example, some sent through relayers), so no message doesn't guarantee nothing happened. A flag is not an accusation: it means Gorget would have required approval. Safe addresses and transactions are public, so anyone can watch any Safe. This page stores nothing; the bot stores only your Telegram chat ID and the Safes you watch.
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
