// GET /api/alerts/status?code=<16 letters/digits> → has the visitor pressed Start in the Telegram bot? (Step 46b)
import { ALERT_CODE, alertStatus } from "@/lib/alerts";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code") ?? "";
  if (!ALERT_CODE.test(code)) return Response.json({ error: "bad code" }, { status: 400 });
  return Response.json(await alertStatus(code), { headers: { "cache-control": "no-store" } });
}
