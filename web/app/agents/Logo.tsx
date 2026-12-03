// Gorget mark (copied from the marketing site, site/app/ui/Logo.tsx): a gold crescent with a lamination line and a rivet.
export function Mark({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="gg-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f6e3a6" />
          <stop offset=".55" stopColor="#d4af37" />
          <stop offset="1" stopColor="#8a6d1d" />
        </linearGradient>
      </defs>
      <path d="M5 11 C12 15.5 28 15.5 35 11 C34 24 28 33 20 35.5 C12 33 6 24 5 11 Z" fill="url(#gg-gold)" />
      <path d="M8.6 19.5 C15 23.2 25 23.2 31.4 19.5" fill="none" stroke="#07070a" strokeOpacity=".55" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="20" cy="28.2" r="1.7" fill="#07070a" fillOpacity=".55" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <Mark />
      <span className="font-display text-xl font-semibold tracking-wide text-bone">Gorget</span>
    </span>
  );
}
