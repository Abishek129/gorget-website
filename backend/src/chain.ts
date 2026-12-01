// Connections to the two chains the backend uses.
//  - real: the chain that holds the Safe + guard (local Anvil in Phases 1–6, public Base Sepolia from Phase 7).
//  - sim:  the backend's private throw-away fork of `real`. Simulations only ever touch this one.
// The sim Anvil MUST run with `--no-storage-caching`: it always forks the newest block, and Anvil's
// disk cache is keyed by (chain id, block number). Locally, test chains reuse those numbers with
// different contents; on public Base Sepolia, recent blocks can be reorged. Either way a cache serves
// stale state (seen in Step 7: sim nonce 1 ≠ real nonce 2 after a reset).
// Fail closed: refuse to start unless both are Base Sepolia (84532) and `sim` is a local Anvil node.
import { createPublicClient, http, type PublicClient } from "viem";
import { baseSepolia } from "viem/chains";

export const BASE_SEPOLIA_CHAIN_ID = 84532;

export type Chains = { real: PublicClient; sim: PublicClient; realUrl: string; simUrl: string };

export function makeChains(realUrl: string, simUrl: string): Chains {
  // cacheTime 0: viem otherwise caches getBlockNumber() for 4 s, and the simulator would reset the
  // fork to an outdated block (seen in Step 7 as an intermittent "sim nonce 1 ≠ real nonce 2").
  const mk = (url: string) =>
    createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(url, { timeout: 10_000, retryCount: 0 }) }) as PublicClient;
  return { real: mk(realUrl), sim: mk(simUrl), realUrl, simUrl };
}

const isLocalUrl = (u: string) => /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(u);

export async function assertChains(c: Chains): Promise<void> {
  if (!isLocalUrl(c.simUrl)) throw new Error(`Refusing: simulation RPC ${c.simUrl} is not local`);
  const [realId, simId] = await Promise.all([c.real.getChainId(), c.sim.getChainId()]);
  if (realId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`Refusing: real chain id ${realId}, expected ${BASE_SEPOLIA_CHAIN_ID}`);
  if (simId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`Refusing: sim chain id ${simId}, expected ${BASE_SEPOLIA_CHAIN_ID}`);
  try {
    await c.sim.request({ method: "anvil_nodeInfo" as never });
  } catch {
    throw new Error("Refusing: simulation RPC is not an Anvil node (needed for snapshots/impersonation)");
  }
}

/** Raw JSON-RPC call with loose typing (Anvil/debug methods viem doesn't type). */
export function rpc<T = unknown>(client: PublicClient, method: string, params: unknown[] = []): Promise<T> {
  return client.request({ method: method as never, params: params as never }) as Promise<T>;
}
