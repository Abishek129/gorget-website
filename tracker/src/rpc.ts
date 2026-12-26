// JSON-RPC client for free public endpoints (Step 37). Read-only methods only.
// - Each endpoint is paced (a minimum gap between requests) instead of bursting and backing off: free endpoints
//   punish bursts with rate-limit errors.
// - `eth_getLogs` without an address goes to the endpoint that allows it (`logs`); everything else rotates over the
//   `state` endpoints, moving to the next one when a request fails.
// - A request that fails on every endpoint after all retries throws: callers never get a guessed value.
import type { ChainConfig, Endpoint } from "./config.ts";

/** Per-request errors that say "try again later", not "this call has no answer" (Step 38f). */
export function isTransient(err: any): boolean {
  const code = Number(err?.code);
  const msg = String(err?.message ?? JSON.stringify(err ?? "")).toLowerCase();
  return code === 429 || code === -32005 || code === -32603 && /timeout|capacity|limit/.test(msg)
    || /rate.?limit|request limit|too many requests|compute units|exceeded|capacity|timed? ?out|timeout|try again|temporar/.test(msg);
}

const READ_ONLY = new Set(["eth_blockNumber", "eth_chainId", "eth_getLogs", "eth_getTransactionReceipt", "eth_getStorageAt", "eth_getCode", "eth_call", "eth_getBalance", "eth_getBlockByNumber", "eth_getTransactionByHash"]);
type Req = { method: string; params: unknown[] };

class Paced {
  private next = 0;
  constructor(readonly ep: Endpoint) {}
  /** Waits for this endpoint's turn. */
  async turn(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.ep.minGapMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }
}

export class Rpc {
  calls = 0;
  retries = 0;
  retryReasons = new Map<string, number>();
  private logs: Paced;
  private state: Paced[];
  private rr = 0;
  // 12 tries with backoff up to 60 s ≈ 6 min of waiting: long enough to sit out a free endpoint's rate-limit penalty
  // (flashbots, Step 38d). Still fails closed after that.
  constructor(chain: ChainConfig, private timeoutMs = 30_000, private maxTries = 12) {
    this.logs = new Paced(chain.logRpc);
    this.state = chain.stateRpcs.map((e) => new Paced(e));
  }

  async one<T = any>(method: string, params: unknown[]): Promise<T> {
    return (await this.batch<T>([{ method, params }]))[0]!;
  }

  /** Runs requests (in batches the endpoint allows). `allowError` marks per-request errors that are expected
   *  (e.g. totalSupply on a contract without it): those return null instead of failing the run. */
  async batch<T = any>(reqs: Req[], allowError?: (r: Req, err: any) => boolean): Promise<(T | null)[]> {
    for (const r of reqs) if (!READ_ONLY.has(r.method)) throw new Error(`refusing non-read-only method ${r.method}`);
    const isLogs = reqs.some((r) => r.method === "eth_getLogs");
    const size = isLogs ? 1 : Math.min(...this.state.map((p) => p.ep.batchSize));
    const out: (T | null)[] = [];
    for (let i = 0; i < reqs.length; i += size) out.push(...(await this.send<T>(reqs.slice(i, i + size), isLogs, allowError)));
    return out;
  }

  private async send<T>(reqs: Req[], isLogs: boolean, allowError?: (r: Req, err: any) => boolean): Promise<(T | null)[]> {
    let last = "";
    for (let attempt = 0; attempt < this.maxTries; attempt++) {
      const p = isLogs ? this.logs : this.state[this.rr++ % this.state.length]!;
      if (attempt) {
        this.retries++;
        const k = `${new URL(p.ep.url).host}: ${last.replace(/\d+/g, "N").slice(0, 80)}`;
        this.retryReasons.set(k, (this.retryReasons.get(k) ?? 0) + 1);
        await new Promise((res) => setTimeout(res, Math.min(60_000, 500 * 2 ** attempt)));
      }
      await p.turn();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      try {
        this.calls++;
        const body = reqs.length === 1 ? { jsonrpc: "2.0", id: 0, ...reqs[0] } : reqs.map((r, id) => ({ jsonrpc: "2.0", id, ...r }));
        const res = await fetch(p.ep.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "gorget-tracker" }, body: JSON.stringify(body), signal: ctl.signal });
        const text = await res.text();
        if (!res.ok) { last = `HTTP ${res.status}: ${text.slice(0, 120)}`; continue; }
        const json = JSON.parse(text);
        const arr: any[] = Array.isArray(json) ? json : [json];
        const byId = new Map(arr.map((x) => [x.id, x]));
        const results: (T | null)[] = [];
        let ok = true;
        for (let id = 0; id < reqs.length; id++) {
          const x = byId.get(id);
          if (!x) { ok = false; last = "missing response"; break; }
          if (x.error) {
            // Step 38f: a transient error (rate limit, timeout, capacity) is always retried, never accepted as "no value".
            if (!isTransient(x.error) && allowError?.(reqs[id]!, x.error)) { results.push(null); continue; }
            ok = false; last = `${reqs[id]!.method}: ${JSON.stringify(x.error).slice(0, 120)}`; break;
          }
          results.push(x.result as T);
        }
        if (ok) return results;
      } catch (e: any) {
        last = e?.name === "AbortError" ? "timeout" : String(e?.message ?? e);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`RPC failed after ${this.maxTries} tries: ${last}`);
  }
}
