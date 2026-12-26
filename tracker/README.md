# Gorget Safe-activity tracker

A read-only scanner of real [Safe](https://safe.global) multisig activity on **Base** and **Ethereum** mainnet. It checks each executed Safe transaction against Gorget's rules and publishes what it finds. It holds no keys that can move funds and never sends a transaction.

Published data (updated every 6 hours by `.github/workflows/tracker.yml`):

| File | What it holds |
| --- | --- |
| `data/published/incidents.json` | Transactions that broke at least one rule, newest first |
| `data/published/stats.json` | Counts per chain and day, the checkpoint block, and notes on method |
| `data/published/modules.json` | Safes seen in the scanned window that have Safe **modules** enabled |

## What it checks

Only **genuine** Safes are counted: the proxy code is one of Safe's official proxies, and slot 0 (the logic contract) is an official Safe singleton (v1.1.1–v1.5.0) at the block before the transaction.

| Rule | Flags |
| --- | --- |
| R0 | Gas-refund fields set (`safeTxGas`, `baseGas`, `gasPrice`, `gasToken`, `refundReceiver`) |
| R2 | Delegatecall to anything other than Safe's own batching contracts |
| R3 | Slot 0 (the Safe's logic contract) changed |
| R4 | Owners or threshold changed |
| R5 | Module, guard or fallback handler changed |
| R10 | Token approval granted (ERC-20, Permit2, NFT). An approval that ends at 0 in the same transaction doesn't count |
| R14 | Unlimited approval: more than the token's total supply, Permit2 max, or "all NFTs" |

**Module executions** (`source: "module"`, label "via module (Guard bypassed)") run through `execTransactionFromModule`. They need no owner signatures, and a Safe v1.4.1 Guard never sees them. They're kept apart from the owner-signed totals (`moduleTxs`, `moduleFlagged`, …). On non-L2 Safes the module's call isn't logged, so those executions are judged from their logs only.

## Read this before quoting the numbers

- **A flag is not an accusation.** Most flagged transactions are normal owner activity, such as approving a well-known DeFi contract. A flag means "Gorget would have required approval for this", not "this was an attack".
- **`usd_at_risk` is a rough lower bound.** It uses the Safe's balance of the approved tokens, or for other rules its ETH plus the most-moved tracked tokens, valued at **current** prices (DeFiLlama). Unpriced tokens count as $0.
- **Coverage is below 100%.** Executions made through another contract (relayers, or several in one transaction) aren't decoded. They are counted as `unreadableTxs`, and `coverage` = read / all genuine executions.
- **History is limited.** The tracker starts 24 hours before its first run and keeps 30 days.

## Run it locally

Needs Node 22.13 or newer (the Telegram bot uses the built-in `node:sqlite`).

```sh
cd tracker
npm ci
npm test
npx tsx src/scan.ts --chain base --out data/live        # last 24 h on the first run, then from the checkpoint
npx tsx src/scan.ts --chain ethereum --out data/live    # needs ALCHEMY_API_KEY (below)
npx tsx scripts/publish.ts                              # data/live → data/published (public fields only)
```

Other options:
- `--hours N`: the first run covers N hours.
- `--from B --to B`: a fixed block range.
- `--max-windows N`: stop after N log windows.

## Secrets

- **Ethereum** needs an archive RPC for historical state. The scanner uses Alchemy when `ALCHEMY_API_KEY` is set: in `tracker/.env` locally (git-ignored), or as the repository secret of the same name for the workflow. **Base** uses public RPCs only.
- The key is never written to any output. `publish.ts` refuses to write a file that contains anything that looks like a key.
- `.env` files and the scanner's working folder (`data/live`, which also holds checkpoint caches) are git-ignored. Only `data/published/` is committed.

## Scheduled run

Every 6 hours, `.github/workflows/tracker.yml`:
1. type-checks and runs the tests;
2. restores `data/live` from the Actions cache, or rebuilds the checkpoint from the published files if the cache was lost;
3. scans both chains from the checkpoint;
4. publishes;
5. commits `data/published/` only if it changed.

If any step fails, nothing is committed. Scan progress is still saved to the cache.

GitHub Actions are pinned to version tags (`@v4`). Pinning them to commit SHAs is a recommended hardening step.

## Telegram alerts (Step 46)

People subscribe on the website's `/alerts` page: they enter a chain and Safe address, click **Open Telegram** and press **Start** in the bot. Telegram then tells the bot their **chat ID** together with the Safe address, and the bot saves that pair (`chat_id → chain, safe`). No phone number is collected: a bot can only message people who pressed Start, and it does so by chat ID.

`scripts/alerts.ts` (started by `scripts/start-live.ps1` when the token is set):
- reads `data/pc-live/incidents.json` every 30 s and messages each chat watching a newly flagged Safe (on its first run, existing incidents are marked as seen, so nobody gets old alerts);
- commands: paste an address (asks Base or Ethereum), `/list`, `/stop 0x…`, `/stopall`, `/help`; at most 5 Safes per chat;
- removes the subscriptions of anyone who blocks the bot;
- keeps its data in an SQLite file, `data/alerts/alerts.db` (git-ignored; built into Node, no database server). Tables: `subscriptions` (chat ID → chain + Safe), `seen_incidents`, `outbox` (alerts not yet sent), `confirmations` (the website's "✓ Subscribed" codes, 30 min). A Step 46 `state.json` is imported once on first start;
- only one copy may run per bot token; a second copy makes Telegram answer 409, and the bot logs a loud warning;

Incidents in the live files carry a private `safeFull` (the full address) for matching. `publish.ts` drops it, so the published files and the website still show shortened addresses only.

Setup: create a bot with @BotFather (`/newbot`), put `TELEGRAM_BOT_TOKEN=…` in `tracker/.env`, and set `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` on Vercel. Run by hand: `npx tsx scripts/alerts.ts`.

## Running everything as one program (Step 48; Railway)

`npm start` (`scripts/run-all.ts`) runs the scanner (`live.ts`), the feed (`feed.ts`, if `TRACKER_FEED_TOKEN` is set) and the Telegram bot (`alerts.ts`, if `TELEGRAM_BOT_TOKEN` is set) together. A program that stops is restarted after a growing pause; SIGTERM/SIGINT stops all three (forced after 20 s). Each log line starts with the program's name.

- **Data:** everything under `DATA_DIR` (default `tracker/data`): `pc-live/`, `pc-published/`, `alerts/alerts.db`.
- **Railway:** `railway.json` starts `node --import tsx scripts/run-all.ts --public`. `--public` makes the feed listen on all addresses, on Railway's `PORT`, so Railway's HTTPS address replaces ngrok. Set `DATA_DIR=/data` and mount a volume at `/data`. Secrets (`TELEGRAM_BOT_TOKEN`, `TRACKER_FEED_TOKEN`, `ALCHEMY_API_KEY`) go in Railway's variables, never in the repo.
- **Health check:** `GET /healthz` → `{"ok":true}` without a token; every data endpoint still needs the token.
- **One bot copy only:** don't run the PC tracker (`start-live.ps1`) and Railway at the same time with the same bot token.
