"use client";
// Sticky top bar. On phones the links fold into a menu button.
import { useState } from "react";
import { Logo } from "./Logo";

// "/#…" so the links also work from other pages (e.g. /check).
const LINKS = [
  { href: "/#product", label: "Product" },
  { href: "/#how", label: "How it works" },
  { href: "/#agents", label: "AI agents" },
  { href: "/#security", label: "Security" },
  { href: "/tracker", label: "Live tracker" },
  { href: "/alerts", label: "Alerts" },
];

export function Nav() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-50 border-b border-gold/10 bg-ink/75 backdrop-blur-xl">
      <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between px-6" aria-label="Main">
        <a href="/" aria-label="Gorget home"><Logo /></a>
        <ul className="hidden items-center gap-9 md:flex">
          {LINKS.map((l) => (
            <li key={l.href}><a href={l.href} className="text-sm text-muted transition-colors hover:text-gold-soft">{l.label}</a></li>
          ))}
        </ul>
        <a href="/check" className="hidden items-center gap-2 rounded-full border border-gold/40 px-4 py-1.5 text-sm text-gold-soft transition hover:border-gold hover:text-gold md:inline-flex">
          <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-gold" />Check your Safe
        </a>
        <button
          type="button" className="rounded-lg p-2 text-bone md:hidden" aria-expanded={open} aria-controls="mobile-menu"
          aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </nav>
      {open && (
        <ul id="mobile-menu" className="border-t border-gold/10 px-6 py-4 md:hidden">
          {LINKS.map((l) => (
            <li key={l.href}><a href={l.href} onClick={() => setOpen(false)} className="block py-2.5 text-bone hover:text-gold-soft">{l.label}</a></li>
          ))}
          <li><a href="/check" className="block py-2.5 text-gold-soft hover:text-gold">Check your Safe</a></li>
        </ul>
      )}
    </header>
  );
}
