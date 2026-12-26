import type { Metadata, Viewport } from "next";
import { Frame } from "../_wt/Frame";

export const metadata: Metadata = {
  title: "Gorget for Safe treasuries: live walkthrough",
  description: "The Bybit attack replayed live: without Gorget the Safe is drained; with Gorget the same signed transaction is refused on-chain.",
};
export const viewport: Viewport = { themeColor: "#07070a" };

export default function TreasuryLayout({ children }: { children: React.ReactNode }) {
  return <Frame>{children}</Frame>;
}
