import type { Metadata, Viewport } from "next";
import { Fraunces, Inter, JetBrains_Mono } from "next/font/google";
import "./agents.css";

// Fonts are downloaded at build time and served from this site (no request to Google from visitors).
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", style: ["normal", "italic"] });
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: "Gorget for AI agents: live walkthrough",
  description: "An AI agent pays over x402 from a wallet that needs Gorget's co-signature. Watch an honest payment go through and five attacks fail, live.",
};
export const viewport: Viewport = { themeColor: "#07070a" };

export default function AgentsLayout({ children }: { children: React.ReactNode }) {
  return <div className={`wt min-h-screen ${fraunces.variable} ${inter.variable} ${mono.variable}`}>{children}</div>;
}
