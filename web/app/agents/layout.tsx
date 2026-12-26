import type { Metadata, Viewport } from "next";
import { Frame } from "../_wt/Frame";

export const metadata: Metadata = {
  title: "Gorget for AI agents: live walkthrough",
  description: "An AI agent pays over x402 from a wallet that needs Gorget's co-signature. Watch an honest payment go through and five attacks fail, live.",
};
export const viewport: Viewport = { themeColor: "#07070a" };

export default function AgentsLayout({ children }: { children: React.ReactNode }) {
  return <Frame>{children}</Frame>;
}
