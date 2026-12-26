import { Fraunces, Inter, JetBrains_Mono } from "next/font/google";
import "./wt.css";

// Shared frame of the investor walkthroughs (/agents, /treasury): brand fonts + the scoped black-and-gold style.
// Fonts are downloaded at build time and served from this site (no request to Google from visitors).
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", style: ["normal", "italic"] });
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export function Frame({ children }: { children: React.ReactNode }) {
  return <div className={`wt min-h-screen ${fraunces.variable} ${inter.variable} ${mono.variable}`}>{children}</div>;
}
