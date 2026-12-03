// Gorget logo (Step 34): cut from the brand file logo.jpeg into transparent PNGs (public/logo.png, public/logo-mark.png).
/* eslint-disable @next/next/no-img-element -- small static logo files; no image optimisation needed */
export function Mark({ className = "h-8 w-8" }: { className?: string }) {
  return <img src="/logo-mark.png" alt="" aria-hidden="true" className={className} />;
}

export function Logo() {
  return <img src="/logo.png" alt="Gorget" width={520} height={164} className="h-9 w-auto" />;
}
