// Current USD prices from DeFiLlama's free coins API (no key). Unknown or low-confidence tokens get no price and are
// counted as $0, so totals are never inflated. Prices are current, not at the time of each transaction.
import { OTHER_TOKEN_CAP_USD, type ChainConfig } from "./config.ts";

export type Price = { usd: number; decimals: number; symbol: string };
const MIN_CONFIDENCE = 0.9;

export class Prices {
  private cache = new Map<string, Price | null>();
  constructor(private chain: ChainConfig) {}

  eth(): Price | null { return this.cache.get("eth") ?? null; }
  token(addr: string): Price | null { return this.cache.get(addr.toLowerCase()) ?? null; }

  /** Fetches prices for tokens not yet looked up (and ETH). Throws if the API can't be reached. */
  async load(tokens: Iterable<string>): Promise<void> {
    const want = [...new Set([...tokens].map((t) => t.toLowerCase()))].filter((t) => !this.cache.has(t));
    const keys = [...(this.cache.has("eth") ? [] : ["coingecko:ethereum"]), ...want.map((t) => `${this.chain.llamaPrefix}:${t}`)];
    for (let i = 0; i < keys.length; i += 50) {
      const part = keys.slice(i, i + 50);
      const res = await fetch(`https://coins.llama.fi/prices/current/${part.join(",")}`, { headers: { "user-agent": "gorget-tracker" }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`price API HTTP ${res.status}`);
      const coins: Record<string, any> = (await res.json()).coins ?? {};
      const norm = new Map(Object.entries(coins).map(([k, v]) => [k.toLowerCase(), v]));
      for (const k of part) {
        const c = norm.get(k.toLowerCase());
        const ok = c && typeof c.price === "number" && (c.confidence ?? 0) >= MIN_CONFIDENCE && (k === "coingecko:ethereum" || Number.isInteger(c.decimals));
        const price: Price | null = ok ? { usd: c.price, decimals: k === "coingecko:ethereum" ? 18 : c.decimals, symbol: c.symbol ?? "?" } : null;
        this.cache.set(k === "coingecko:ethereum" ? "eth" : k.slice(this.chain.llamaPrefix.length + 1).toLowerCase(), price);
      }
    }
  }
}

/** Step 45: how much of one priced transfer (or balance) counts in the headline dollar totals. Major (liquid) tokens
 *  count in full; any other token counts at most OTHER_TOKEN_CAP_USD, and the rest is reported apart as notional. */
export function headlineUsd(token: string, usd: number, chain: Pick<ChainConfig, "majorTokens">): { counted: number; other: number } {
  if (!(usd > 0)) return { counted: 0, other: 0 };
  if (chain.majorTokens[token.toLowerCase()] || usd <= OTHER_TOKEN_CAP_USD) return { counted: usd, other: 0 };
  return { counted: OTHER_TOKEN_CAP_USD, other: usd - OTHER_TOKEN_CAP_USD };
}

/** amount (smallest units) × price → USD, as a plain number for display (amounts are bigint until here). */
export function toUsd(amount: bigint, p: Price | null): number {
  if (!p || amount === 0n) return 0;
  const scale = 10n ** BigInt(p.decimals);
  const whole = Number(amount / scale) + Number(amount % scale) / Number(scale);
  return whole * p.usd;
}
