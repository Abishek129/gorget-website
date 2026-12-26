# Live Safe tracker: what the website shows and how it gets the data

For whoever maintains the **gorget-site** website (Next.js on Vercel). Updated 14 Dec 2026.

## 1. What the tracker is

A program on the Gorget PC reads every transaction executed by a real Safe on **Base** and **Ethereum** mainnet. It checks each one against Gorget's rules, the same rules the Gorget firewall enforces before execution.

- A transaction that breaks a rule is a **flagged transaction** ("incident"): something Gorget would have blocked or held for approval.
- It is read-only: nothing is signed or sent.
- The PC scans nonstop. It publishes new results every few minutes:
  - Base data is a few minutes behind the chain.
  - Ethereum data is about 13 minutes behind, on purpose: it waits for 64 blocks so the data is final.

The website shows these results on a **/tracker** page.

## 2. How the data gets to the website

```
Visitor's browser ──▶ gorget-site on Vercel ──▶ ngrok ──▶ Gorget PC
   /tracker page        /api/tracker (server)      tunnel     feed on 127.0.0.1:8820
                        adds the secret token                 (scanner runs next to it)
```

Rules:
1. **Only the website's server calls the feed. The browser never does.**
   - The token stays secret.
   - Visitors never see ngrok's warning page (free ngrok shows one to browsers).
   - It keeps traffic low, because ngrok's free plan allows 1 GB a month.
2. **The browser only calls the website's own `/api/tracker`.**
3. **When the PC is off, the page says so** (OFFLINE). It never shows old data as live.

## 3. Settings in Vercel

Project → Settings → Environment Variables (Production, and Preview if wanted):

| Name | Value | Secret? |
|---|---|---|
| `TRACKER_FEED_URL` | `https://<your-ngrok-domain>` | No |
| `TRACKER_FEED_TOKEN` | The shared token. It is in `tracker/.env` on the Gorget PC; ask the PC owner to copy it to you privately. | **Yes** |

Rules for the token:
- Never put it in code, in a `NEXT_PUBLIC_*` variable, in a commit or in a chat.
- If it leaks, the PC owner generates a new one in `tracker/.env`, restarts the tracker, and updates Vercel.

Redeploy after adding or changing the variables.

## 4. The feed (server-to-server API)

Base URL: `TRACKER_FEED_URL`. Only `GET` is accepted.

Every request must send these headers:

| Header | Value | Why |
|---|---|---|
| `Authorization` | `Bearer <TRACKER_FEED_TOKEN>` | Without it, or with a wrong token: `401` |
| `ngrok-skip-browser-warning` | `1` (any value) | Skips ngrok's warning page |
| `Accept-Encoding` | `gzip` | About 14 KB instead of about 75 KB (most HTTP clients send this already) |

### Endpoints

| Path | Returns |
|---|---|
| `GET /v1/snapshot` | Everything the page needs (below). Sends an `ETag`; with `If-None-Match: <etag>` the answer is `304` when nothing changed. |
| `GET /v1/health` | `{ "ok": true, "servedAt": "…", "updatedAt": "…" }`, for a quick status check |

### Errors

| Status | Meaning | Website should |
|---|---|---|
| `401` | Wrong or missing token | Treat as offline; check the Vercel variable |
| `404` | Unknown path | Fix the path |
| `405` | Not `GET` | Use `GET` |
| `429` | More than 60 requests a minute | Cache longer (section 6) |
| `503` | The tracker has no data yet, or the data failed its safety check | Treat as offline |
| Timeout or connection error | PC off, sleeping, or ngrok not running | Treat as offline |

Use a timeout of about 8 seconds.

### `/v1/snapshot` response

```jsonc
{
  "kind": "gorget-tracker-feed",          // check this
  "version": 1,                            // and this; refuse anything else
  "servedAt": "2026-12-14T00:41:04.697Z",  // when the PC answered
  "live": {
    "startedAt": "2026-12-14T00:35:00Z",   // when the scanner was started
    "updatedAt": "2026-12-14T00:41:04Z",   // when the data last changed: use this for LIVE vs DELAYED
    "rounds": 12,
    "lastPublishOk": true
  },
  "last7Days": { "safeTxs": 0, "usdScanned": 0, "flaggedTxs": 0, "usdAtRisk": 0, "byRule": {}, "allSafeExecutions": 0, "unreadableTxs": 0, "coverage": 0 },
  "modulesLast7Days": { "moduleTxs": 0, "moduleUsdMoved": 0, "moduleFlagged": 0, "moduleUsdAtRisk": 0, "moduleByRule": {} },
  "chains": {
    "base": {
      "lastBlock": 70085165,               // last block checked
      "live": {
        "lastBlockTime": "…",              // time of that block
        "lagSec": 95,                      // how far behind the chain, in seconds (null = unknown)
        "lastScanAt": "…",
        "lastScanOk": true                 // false = the last scan failed; it retries
      },
      "days": {                            // last 7 days, key = UTC date
        "2026-12-14": {
          "safeTxs": 0,                    // owner-signed Safe transactions checked
          "allSafeExecutions": 0,          // all Safe executions seen (coverage = safeTxs / allSafeExecutions)
          "usdScanned": 0,                 // USD that left those Safes
          "flaggedTxs": 0,                 // owner-signed transactions flagged
          "usdAtRisk": 0,                  // USD at risk in them (a lower bound)
          "byRule": { "R10": 0 },
          "moduleTxs": 0,                  // executions by Safe modules (no owner signatures)
          "moduleFlagged": 0, "moduleUsdMoved": 0, "moduleUsdAtRisk": 0, "moduleByRule": {}
        }
      }
    },
    "ethereum": { "…": "same shape" }
  },
  "incidents": [                           // newest first, at most 100
    {
      "id": "base:0x…:12",
      "chain": "base",                     // "base" | "ethereum"
      "tx_hash": "0x…",
      "explorer": "https://basescan.org/tx/0x…",  // link for "view on explorer"
      "block": 70085100,
      "time": "2026-12-14T00:39:12.000Z",
      "safe": "0x0d7c…a1b2",               // already shortened; never show full addresses
      "rules": ["R10"],                    // which rules it broke (table below)
      "details": ["R10: spending permission on 0xA0b8…eB48 to 0xeE8F…1234"],
      "usd_at_risk": 5944.12,
      "usd_moved": 0.13,
      "executed": true,                    // false = the Safe tx failed; null = unknown
      "source": "event",                   // "event" | "input" = owner-signed; "module" = run by a Safe module
      "label": "via module (Guard bypassed)"  // optional; also "official Safe upgrade"
    }
  ],
  "incidentsTotal": 170,                   // all incidents kept (last 30 days)
  "modules": {                             // Safes seen with modules enabled
    "base": {
      "withModules": 4700, "unknown": 0,
      "latest": [ { "safe": "0x…", "status": "ok", "modules": ["0x…"], "more_than_10": false, "checked_at": "…" } ]  // up to 50
    }
  },
  "notes": ["How each number is measured…"]  // show under "How this is measured"
}
```

Field rules:
- All amounts are plain numbers in USD at current prices.
- All times are ISO-8601 UTC.
- Unknown fields may be added later; ignore them.
- If `kind` or `version` doesn't match, treat the feed as offline.

### Rule names for display

| Rule | Show as |
|---|---|
| R0 | gas-refund fields set |
| R2 | delegatecall outside Safe's own batching |
| R3 | Safe logic contract (slot 0) changed |
| R4 | owners or threshold changed |
| R5 | module, guard or fallback handler changed |
| R10 | token spending permission granted |
| R14 | unlimited token approval |

## 5. What the /tracker page shows

1. **Status badge**, worked out on the website's server:

   | Badge | When | Text next to it |
   |---|---|---|
   | **LIVE** (green, pulsing dot) | Feed answered and `live.updatedAt` is less than 10 min old | "Updated N min ago · refreshes every minute" |
   | **DELAYED** (gold) | Feed answered but `updatedAt` is older | "The tracker PC last reported N min ago; it may be catching up or paused." |
   | **OFFLINE** (red) | Feed didn't answer, or answered with an error | "The live tracker is not running right now." If this server instance still holds data from the last day, show it with "Showing the last data received, from N ago". Otherwise show no numbers. |

2. **One card per chain** (Base, Ethereum):
   - last block checked, and "N min behind the chain" (from `chains.<chain>.live.lagSec`; "last scan failed, retrying" when `lastScanOk` is false);
   - Safe transactions checked today / in 7 days;
   - flagged today / in 7 days;
   - USD at risk in 7 days, "of $X moved";
   - module executions in 7 days, with flagged and at-risk counts;
   - "N Safes seen with modules enabled".
3. **Flagged transactions list** (newest first). Filters: all chains / Base / Ethereum, and "via module only". Each row shows:
   - time ago, chain, rule badges (hover = rule name), label, "tx failed" when `executed` is false, USD at risk;
   - the rule names in words and the first 3 `details` lines;
   - the shortened Safe address and the explorer link.
4. **Safes with modules enabled**: a short list (first 12 per chain), with one sentence on why modules matter: they can move funds with no owner signature, and a Safe Guard (v1.4.1) never sees them.
5. **"How this is measured"**: a collapsible list of `notes`.

The browser refreshes from `/api/tracker` every 60 seconds.

## 6. Caching and limits

- Website's server: call the feed **at most once a minute** (in-memory cache of 60 s).
- `/api/tracker` response header: `Cache-Control: public, s-maxage=60, stale-while-revalidate=60`. Vercel's CDN then answers repeat visitors itself, so the PC is asked about once a minute however many people visit.
- Bandwidth: one call a minute × about 14 KB is about 600 MB a month at most, inside ngrok's free 1 GB. Unchanged data costs almost nothing with `If-None-Match` (optional).
- The feed allows 60 authorized requests a minute. More gets `429`.

## 7. Ready-made code

The main Gorget repo has a working version, built and tested against the live feed. Its `site/` folder is the same Next.js marketing site. Copy these files into gorget-site:

| File | What it does |
|---|---|
| `site/lib/tracker.ts` | Server-only loader: calls the feed with the headers above, 8 s timeout, 60 s cache, LIVE/DELAYED/OFFLINE, last data kept up to 24 h. Also holds the TypeScript types for the response. |
| `site/app/api/tracker/route.ts` | `GET /api/tracker` with the CDN cache header |
| `site/app/tracker/page.tsx` | The page (server-rendered first view) |
| `site/app/tracker/TrackerView.tsx` | The page body (client component, refreshes every minute) |
| `site/app/ui/Nav.tsx`, `site/app/ui/sections.tsx` | One link each: "Live tracker" in the top bar, "Live Safe tracker" in the footer |

No new npm packages are needed.

Minimal version of the server call, if the page is built differently:

```ts
// Server side only (route handler or server component). Never in a "use client" file.
const r = await fetch(`${process.env.TRACKER_FEED_URL}/v1/snapshot`, {
  headers: {
    authorization: `Bearer ${process.env.TRACKER_FEED_TOKEN}`,
    "ngrok-skip-browser-warning": "1",
  },
  signal: AbortSignal.timeout(8_000),
  cache: "no-store",
});
const feed = r.ok ? await r.json() : null;
const ok = feed?.kind === "gorget-tracker-feed" && feed?.version === 1;
const mode = !ok ? "offline" : Date.now() - Date.parse(feed.live.updatedAt) < 10 * 60_000 ? "live" : "delayed";
```

## 8. Checks before going public

1. Locally: add `TRACKER_FEED_URL` and `TRACKER_FEED_TOKEN` to `.env.local` (git-ignored), run `npm run dev`, open `/tracker` → **LIVE** badge and incidents.
2. Set `TRACKER_FEED_URL` to a wrong address → **OFFLINE**, and no crash.
3. Search the build output for the token. It must appear in no file under `.next/static`, and the browser's network tab must show no calls to ngrok.
4. After deploying to Vercel: the same LIVE check on the public site. Then ask the PC owner to stop the tracker for a minute → OFFLINE within about 2 minutes (one-minute caches) → back to LIVE after restart.

## 9. Running the tracker (Gorget PC owner)

- Start: `powershell -ExecutionPolicy Bypass -File scripts\start-live.ps1` in the Gorget repo.
  - It starts the scanner, the feed and ngrok, restarts any that stops, and keeps the PC awake.
  - Ctrl+C stops all three.
- Logs are in `tracker/data/pc-logs/`.
- The page is only LIVE while the PC is on and this script runs. Sleep, restarts and Windows updates make it OFFLINE until restarted.
