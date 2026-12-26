import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Gorget: a transaction firewall for crypto treasuries and AI agents",
  icons: { icon: "/icon.png" },
  description: "Guided demo on Base Sepolia (test money only): run attacks and see Gorget allow or block them, with reasons, real speed and on-chain proof.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
