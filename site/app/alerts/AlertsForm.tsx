"use client";
// Step 46: builds the Telegram link t.me/<bot>?start=<b|e>_<40 hex>_<code>. Nothing is saved here: the bot saves the
// subscription (Safe + Telegram chat ID) when the visitor presses Start.
// Step 46b: the random one-time <code> lets this page ask /api/alerts/status whether Start was pressed, and then show
// "✓ Subscribed". The page never learns the visitor's Telegram ID.
import { useEffect, useRef, useState, type FormEvent } from "react";

type ChainKey = "base" | "ethereum";
const CHAINS: { key: ChainKey; name: string; code: string }[] = [
  { key: "base", name: "Base", code: "b" },
  { key: "ethereum", name: "Ethereum", code: "e" },
];
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const POLL_MS = 4_000;
const GIVE_UP_MS = 15 * 60_000;

type Status =
  | { state: "confirmed"; status: "added" | "exists" | "limit"; chain: ChainKey; safe: string }
  | { state: "waiting" } | { state: "unavailable" } | { state: "timeout" };

/** 16 random letters/digits (about 95 bits) from the browser's secure random source. */
function newCode(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  while (out.length < 16) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && out.length < 16) out.push(abc[b % 62]!); // 248 = 4×62: no bias
  }
  return out.join("");
}

export function AlertsForm({ bot }: { bot: string | null }) {
  const [chain, setChain] = useState<ChainKey>("base");
  const [address, setAddress] = useState("");
  const [link, setLink] = useState<{ url: string; code: string } | null>(null);
  const [status, setStatus] = useState<Status>({ state: "waiting" });
  const unavailableInARow = useRef(0);

  // /alerts?chain=base&address=0x… (linked from /check) fills the form.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const c = q.get("chain"), a = q.get("address")?.trim() ?? "";
    if (c === "base" || c === "ethereum") setChain(c);
    if (ADDR.test(a)) setAddress(a);
  }, []);

  // While a link is shown and not yet confirmed: ask every few seconds, for at most 15 minutes.
  useEffect(() => {
    if (!link) return;
    let stop = false;
    const started = Date.now();
    unavailableInARow.current = 0;
    async function poll() {
      while (!stop) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        if (stop) return;
        if (Date.now() - started > GIVE_UP_MS) { setStatus({ state: "timeout" }); return; }
        try {
          const r = await fetch(`/api/alerts/status?code=${link!.code}`, { cache: "no-store" });
          const b = (await r.json()) as Status;
          if (b.state === "confirmed") { setStatus(b); return; }
          unavailableInARow.current = b.state === "unavailable" ? unavailableInARow.current + 1 : 0;
          // One failed call can be a blip; only say "can't confirm" after three in a row.
          setStatus(unavailableInARow.current >= 3 ? { state: "unavailable" } : { state: "waiting" });
        } catch {
          unavailableInARow.current++;
          if (unavailableInARow.current >= 3) setStatus({ state: "unavailable" });
        }
      }
    }
    void poll();
    return () => { stop = true; };
  }, [link]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const a = address.trim();
    if (!bot || !ADDR.test(a)) return;
    const code = newCode();
    const c = CHAINS.find((x) => x.key === chain)!.code;
    setStatus({ state: "waiting" });
    setLink({ url: `https://t.me/${bot}?start=${c}_${a.slice(2).toLowerCase()}_${code}`, code });
  }

  const reset = () => setLink(null);

  if (!bot) {
    return <p className="panel mt-12 p-5 text-sm text-muted sm:p-6">Telegram alerts aren't switched on yet. Please check back soon.</p>;
  }

  const field = "w-full rounded-xl border border-gold/20 bg-ink-2 px-4 py-3 text-bone outline-none transition focus:border-gold/70";
  const chainName = (k: ChainKey) => CHAINS.find((c) => c.key === k)!.name;
  return (
    <>
      <form onSubmit={submit} className="panel mt-12 grid gap-4 p-5 sm:grid-cols-[11rem_1fr_auto] sm:items-end sm:p-6">
        <label className="grid gap-2 text-sm">
          <span className="text-muted">Network</span>
          <select value={chain} onChange={(e) => { setChain(e.target.value as ChainKey); reset(); }} className={field}>
            {CHAINS.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
        </label>
        <label className="grid gap-2 text-sm">
          <span className="text-muted">Safe address</span>
          <input value={address} onChange={(e) => { setAddress(e.target.value); reset(); }} placeholder="0x…" spellCheck={false} autoComplete="off"
            className={`${field} font-mono text-sm`} required pattern="^\s*0x[0-9a-fA-F]{40}\s*$" title="0x followed by 40 hex characters" />
        </label>
        <button type="submit" className="rounded-xl bg-gold px-6 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft">Continue</button>
      </form>

      <div aria-live="polite">
        {link && status.state === "confirmed" && status.status !== "limit" && (
          <div className="mt-6 rounded-xl border border-allow/40 bg-allow/[0.07] p-5 sm:p-6">
            <p className="text-lg font-medium text-bone">✓ Subscribed</p>
            <p className="mt-2 text-sm text-muted">
              {status.status === "exists" ? "You were already subscribed. " : ""}Alerts for <span className="font-mono text-bone">{status.safe}</span> on {chainName(status.chain)} will come to your Telegram. Send <span className="font-mono text-bone">/stop</span> to the bot to unsubscribe.
            </p>
          </div>
        )}
        {link && status.state === "confirmed" && status.status === "limit" && (
          <div className="mt-6 rounded-xl border border-block/40 bg-block/[0.07] p-5 text-sm text-bone sm:p-6">
            Not added: you already watch 5 Safes, the most per person. Send <span className="font-mono">/list</span> to the bot, then <span className="font-mono">/stop 0x…</span> to make room, and try again.
          </div>
        )}
        {link && status.state !== "confirmed" && (
          <div className="panel mt-6 grid gap-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="max-w-lg text-sm text-muted">Last step: open Telegram and press <span className="text-bone">Start</span>. This page will confirm by itself.</p>
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-gold px-6 py-3 text-sm font-semibold text-ink transition hover:bg-gold-soft">Open Telegram</a>
            </div>
            <p className="flex items-center gap-2 text-xs text-faint">
              {status.state === "waiting" && <><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-gold" />Waiting for you to press Start in Telegram…</>}
              {status.state === "unavailable" && <>Couldn't confirm from here right now. If the bot replied "You'll get alerts…" in Telegram, you're subscribed.</>}
              {status.state === "timeout" && <>Stopped waiting. If the bot replied in Telegram, you're subscribed; otherwise click Continue to get a new link.</>}
            </p>
          </div>
        )}
      </div>
    </>
  );
}
