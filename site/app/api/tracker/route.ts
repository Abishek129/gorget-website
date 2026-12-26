// GET /api/tracker → the tracker data for the /tracker page (live feed, committed snapshot, or none).
// Cached for a minute at the CDN, so the Gorget PC is asked at most about once a minute however many people visit.
import { loadTracker } from "@/lib/tracker";

export const dynamic = "force-dynamic";

export async function GET() {
  const result = await loadTracker();
  return Response.json(result, { headers: { "cache-control": "public, s-maxage=60, stale-while-revalidate=60" } });
}
