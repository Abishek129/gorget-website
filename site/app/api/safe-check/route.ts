// POST /api/safe-check  { chainId, address }  →  read-only risk report (see lib/safe-check.ts).
// Input is validated strictly; requests are rate-limited; nothing is stored or logged per address.
import { isAddress } from "viem";
import { chainById, rpcFor } from "@/lib/chains";
import { checkSafe } from "@/lib/safe-check";

export const dynamic = "force-dynamic";

const PER_VISITOR_MS = 10_000; // 1 check per 10 s per visitor
const GLOBAL_PER_MIN = 30; // protects the public RPCs' quotas
const lastByVisitor = new Map<string, number>();
let windowStart = 0, windowCount = 0;

// The visitor's address as seen by the hosting proxy. Without a trusted proxy in front (local runs), every request
// counts as the same visitor, which is stricter, not looser.
function visitor(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

function json(status: number, body: unknown) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  let input: unknown;
  try { input = await req.json(); } catch { return json(400, { error: "Send JSON: { chainId, address }." }); }
  const { chainId, address } = (input ?? {}) as { chainId?: unknown; address?: unknown };
  const chain = typeof chainId === "number" ? chainById(chainId) : undefined;
  if (!chain) return json(400, { error: "Pick one of the listed chains." });
  if (typeof address !== "string" || !isAddress(address.trim(), { strict: false })) return json(400, { error: "That isn't a valid address (0x followed by 40 hex characters)." });

  const now = Date.now();
  const who = visitor(req);
  if (now - (lastByVisitor.get(who) ?? 0) < PER_VISITOR_MS) return json(429, { error: "One check every 10 seconds, please." });
  if (now - windowStart > 60_000) { windowStart = now; windowCount = 0; }
  if (windowCount >= GLOBAL_PER_MIN) return json(429, { error: "The checker is busy. Try again in a minute." });
  lastByVisitor.set(who, now);
  windowCount++;
  if (lastByVisitor.size > 10_000) lastByVisitor.clear();

  try {
    const report = await checkSafe(chain, rpcFor(chain), address.trim());
    return json(200, report);
  } catch {
    // Fail closed: no partial "all good". The reason stays generic (no RPC details leak to the browser).
    return json(502, { error: `Couldn't read ${chain.name} right now, so nothing was verified. Try again shortly.` });
  }
}
