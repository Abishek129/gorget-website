// Step 46b: asks the tracker PC (through the same token-protected feed as /tracker) whether the visitor holding this
// one-time code pressed Start in the Telegram bot. Server-side only: the feed address and token never reach the browser.
// The answer holds a yes/no, the result, the chain and a SHORT address. Never the Telegram chat ID.
import { feedConfig } from "./tracker";

export const ALERT_CODE = /^[A-Za-z0-9]{16}$/;
export type AlertStatus =
  | { state: "confirmed"; status: "added" | "exists" | "limit"; chain: "base" | "ethereum"; safe: string }
  | { state: "waiting" }       // the bot hasn't seen Start with this code (yet)
  | { state: "unavailable" };  // the tracker PC is off or unreachable: can't tell

export async function alertStatus(code: string): Promise<AlertStatus> {
  const cfg = feedConfig();
  if (!cfg || !ALERT_CODE.test(code)) return { state: "unavailable" };
  try {
    const r = await fetch(`${cfg.url}/v1/alerts/status?code=${code}`, {
      headers: { authorization: `Bearer ${cfg.token}`, "ngrok-skip-browser-warning": "1", accept: "application/json" },
      signal: AbortSignal.timeout(6_000), cache: "no-store",
    });
    const b = r.ok ? await r.json() : null;
    if (b?.kind !== "gorget-alert-status") return { state: "unavailable" };
    if (b.found !== true) return { state: "waiting" };
    // Fields picked one by one and checked, so nothing else from the PC can reach the browser.
    if (!["added", "exists", "limit"].includes(b.status) || !["base", "ethereum"].includes(b.chain) || !/^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/.test(b.safe ?? ""))
      return { state: "unavailable" };
    return { state: "confirmed", status: b.status, chain: b.chain, safe: b.safe };
  } catch {
    return { state: "unavailable" };
  }
}
