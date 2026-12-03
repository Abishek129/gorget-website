// The places where demo scenarios run, each with its OWN Gorget server and x402 pieces:
//   public: the deployed demo on public Base Sepolia (or, for tests, a local stand-in chain: RUNNER_PUBLIC=local)
//   local:  a private local fork, reset to a clean snapshot before every run (clock jumps, "Gorget down", bursts)
// The runner plays the owners, the agent, the merchant and the facilitator. Gorget holds only its own keys.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, getAddress, http, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem";
import { baseSepolia } from "viem/chains";
import { startNet, REPO, MULTISEND_CALL_ONLY, type Net } from "../lib/localnet.js";
import { Owners } from "../lib/owners.js";
import { startServer, type Server } from "../lib/server.js";
import { startFacilitator, type Facilitator } from "../x402/facilitator.js";
import { startMerchant, type Merchant } from "../x402/merchant.js";

export type Network = "Base Sepolia" | "local fork" | "local stand-in";
export type GorgetStatus = { state: "starting" | "ok"; sinceMs: number; detail: string };

export type Target = {
  network: Network;
  real: PublicClient;
  rpcUrl: string;
  safe: Address; guard: Address; mockUsdc: Address; circleUsdc: Address; agentWallet: Address;
  slotWriter: Address; drainImpl: Address;
  owners: Owners;
  ownerAddresses: Address[];
  agentKey: Hex;
  who: { designer: Address; payroll: Address; merchant: Address; attacker: Address; stranger: Address; facilitator: Address; owner1: Address; approver: Address };
  explorer: ((kind: "tx" | "address", h: string) => string) | null;
  gorgetUrl: () => string;
  merchant: Merchant; evil: Merchant; facilitator: Facilitator;
  policy: any;
  /** local only: move the chain clock forward (mines a block). */
  timeJump?: (seconds: number) => Promise<void>;
  /** local only: send a raw tx from an unlocked Anvil account (used for "a stranger writes an approval"). */
  send?: (from: Address, to: Address, data: Hex) => Promise<{ status: string; hash: Hex }>;
  attackerEoa?: Address;
  /** local only: stop / start Gorget (the "Gorget is down" scenario). */
  stopGorget?: () => Promise<void>;
  startGorget?: () => Promise<void>;
  /** local only: back to the clean snapshot, with a fresh Gorget (so visitors never affect each other). */
  reset?: () => Promise<void>;
  /** local only: what the running Gorget printed (tests). */
  gorgetOutput?: () => string[];
  /** public only: whether Gorget has finished starting (it loads in the background). Absent = always ready. */
  gorgetStatus?: () => GorgetStatus;
  /** local only: move the chain clock up to the computer's clock (mines one block). */
  syncClock?: () => Promise<void>;
  stop(): Promise<void>;
};

const CIRCLE_USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
const label = (l: string) => getAddress(keccak256(toHex(`gorget-demo:${l}`)).slice(0, 42));
const DATA = join(REPO, "acceptance", "data-runner");

function policyFor(o: {
  mockUsdc: Address; agentWallet: Address; recipients: Address[]; merchant: Address; merchantOrigin: string;
  maxTxPerHour: number; agentPerHour: number; ethDirect: boolean;
}) {
  return {
    maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: o.maxTxPerHour, ethPriceUsd: 3000,
    tokens: [
      { symbol: "mUSDC", address: o.mockUsdc, decimals: 6, priceUsd: 1 },
      { symbol: "USDC", address: CIRCLE_USDC, decimals: 6, priceUsd: 1 },
    ],
    allowedRecipients: [...o.recipients, o.agentWallet],
    allowedDelegatecallTargets: [MULTISEND_CALL_ONLY], allowedSpenders: [], approvalTtlSeconds: 300,
    ethDirectPaymentsOnly: o.ethDirect,
    agent: {
      token: CIRCLE_USDC, allowedMerchants: [o.merchant],
      merchantOrigins: [{ merchant: o.merchant, origin: o.merchantOrigin }],
      maxPerPaymentUsd: 1, dailyCapUsd: 5, maxPaymentsPerHour: o.agentPerHour, walletTopUpCapUsd: 10,
    },
  };
}

function gorgetEnv(o: { rpcUrl: string; safe: Address; guard: Address; approverKey: Hex; cosignerKey: Hex; agentWallet: Address; startBlock: string; dir: string; policy: any }) {
  mkdirSync(o.dir, { recursive: true });
  const policyFile = join(o.dir, "policy.json");
  writeFileSync(policyFile, JSON.stringify(o.policy, null, 2));
  return {
    REAL_RPC_URL: o.rpcUrl, SAFE_ADDRESS: o.safe, GUARD_ADDRESS: o.guard, APPROVER_PRIVATE_KEY: o.approverKey,
    POLICY_FILE: policyFile, LEDGER_START_BLOCK: o.startBlock, CHECK_LOG: join(o.dir, "checks.log"),
    LOG_RANGE_BLOCKS: "200", ETH_OUTFLOW_SOURCE: "safe-event",
    AGENT_WALLET_ADDRESS: o.agentWallet, GORGET_COSIGNER_PRIVATE_KEY: o.cosignerKey,
    AGENT_RESERVATIONS_FILE: join(o.dir, "agent-reservations.json"),
    // Step 26: restarts read only new blocks (the public chain: seconds instead of ~19 min). Used only if it matches
    // this setup and the chain (block hash), so a reverted fork or a different chain is never trusted.
    HISTORY_CACHE_DIR: join(o.dir, "history"),
  };
}

const envKey = (n: string): Hex => {
  const v = process.env[n];
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${n} missing in .env`);
  return v as Hex;
};

/** The deployed demo on PUBLIC Base Sepolia (deployments/base-sepolia.json + the fresh .env keys). */
export async function publicTarget(ports: { gorget: number; facilitator: number; merchant: number; evil: number }): Promise<Target> {
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL ?? "https://sepolia.base.org";
  const real = createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(rpcUrl, { retryCount: 3, retryDelay: 500 }) }) as PublicClient;
  const id = await real.getChainId();
  if (id !== 84532) throw new Error(`Refusing: chain ${id} is not Base Sepolia`);
  const dep = JSON.parse(readFileSync(join(REPO, "deployments", "base-sepolia.json"), "utf8"));
  const facilitator = await startFacilitator(rpcUrl, envKey("FACILITATOR_PRIVATE_KEY"), ports.facilitator);
  const who = {
    designer: label("designer"), payroll: label("payroll"), merchant: label("weather-merchant"), attacker: label("attacker"),
    stranger: label("stranger"), facilitator: getAddress(dep.facilitator), owner1: getAddress(dep.owners[0]), approver: getAddress(dep.approver),
  };
  const common = { asset: CIRCLE_USDC, amount: "10000", facilitatorUrl: facilitator.url }; // 0.01 USDC per forecast
  const merchant = await startMerchant({ port: ports.merchant, payTo: who.merchant, ...common });
  const evil = await startMerchant({ port: ports.evil, payTo: who.attacker, ...common });
  const policy = policyFor({ mockUsdc: dep.mockUsdc, agentWallet: dep.agentWallet, recipients: [who.designer, who.payroll], merchant: who.merchant, merchantOrigin: merchant.url, maxTxPerHour: 15, agentPerHour: 30, ethDirect: true }); // Step 27: 15/hour on the shared Safe
  const env = gorgetEnv({
    rpcUrl, safe: dep.safe, guard: dep.guard, approverKey: envKey("APPROVER_PRIVATE_KEY"), cosignerKey: envKey("GORGET_COSIGNER_PRIVATE_KEY"),
    agentWallet: dep.agentWallet, startBlock: String(dep.safeDeployBlock), dir: join(DATA, "public"), policy,
  });
  // Gorget on the public chain rebuilds 24 h of history at startup. The public RPC allows 200 blocks per log request,
  // so that takes ~2,160 requests (~10 min). Load it in the background so the rest of the demo is usable at once;
  // until it is ready, nothing on the public chain is approved (fail closed). A failed start is retried.
  const g = startInBackground(env, ports.gorget);
  const ownerKeys = [envKey("OWNER1_PRIVATE_KEY"), envKey("OWNER2_PRIVATE_KEY"), envKey("OWNER3_PRIVATE_KEY")];
  const EXPLORER = "https://sepolia.basescan.org";
  return {
    network: "Base Sepolia", real, rpcUrl, safe: dep.safe, guard: dep.guard, mockUsdc: dep.mockUsdc, circleUsdc: CIRCLE_USDC,
    agentWallet: dep.agentWallet, slotWriter: dep.attackerSlotWriter, drainImpl: dep.drainImpl,
    owners: new Owners(real, rpcUrl, ownerKeys, dep.safe), ownerAddresses: dep.owners, agentKey: envKey("AGENT_PRIVATE_KEY"),
    who, explorer: (k, h) => `${EXPLORER}/${k}/${h}`, gorgetUrl: g.url, gorgetStatus: g.status, merchant, evil, facilitator, policy,
    stop: async () => { await g.stop(); for (const s of [merchant, evil, facilitator]) await s.stop().catch(() => undefined); },
  };
}

const START_WAIT_MS = 30 * 60_000;
const RETRY_AFTER_MS = 30_000;

/** Start Gorget without blocking; retry on failure until stopped. The status says what is happening. */
export function startInBackground(env: Record<string, string>, port: number, o: { waitMs?: number; retryMs?: number } = {}) {
  let server: Server | null = null;
  let stopped = false;
  let state: GorgetStatus = { state: "starting", sinceMs: Date.now(), detail: "reading the last 24 h of history from the chain" };
  let attempt = 0;
  (async () => {
    while (!stopped && !server) {
      attempt++;
      try {
        const s = await startServer(env, port, { waitMs: o.waitMs ?? START_WAIT_MS });
        if (stopped) { await s.stop(); return; }
        server = s;
        const took = Math.round((Date.now() - state.sinceMs) / 1000);
        state = { state: "ok", sinceMs: Date.now(), detail: `ready (took ${took} s, attempt ${attempt})` };
        console.log(`Gorget (public chain) ready after ${took} s, attempt ${attempt}`);
      } catch (e) {
        const msg = (e as Error).message.split("\n").filter(Boolean).slice(0, 2).join(" ");
        state = { state: "starting", sinceMs: state.sinceMs, detail: `attempt ${attempt} failed (${msg}); retrying` };
        console.error(`Gorget (public chain) start attempt ${attempt} failed: ${msg}`);
        await new Promise((r) => setTimeout(r, o.retryMs ?? RETRY_AFTER_MS));
      }
    }
  })();
  return {
    url: () => server?.url ?? `http://127.0.0.1:${port}`,
    status: (): GorgetStatus => state,
    stop: async () => { stopped = true; if (server) await server.stop(); },
  };
}

/**
 * A local chain with everything deployed (startNet). `resettable` = the "local fork" target: snapshot after setup,
 * and reset() reverts to it and restarts Gorget with an empty data folder before every run.
 */
export async function localTarget(o: {
  network: Network; resettable: boolean; chain: { real: number; sim: number };
  ports: { gorget: number; facilitator: number; merchant: number; evil: number };
}): Promise<Target> {
  const net: Net = await startNet(o.chain);
  const rpc = (method: string, params: unknown[] = []) => net.real.request({ method: method as never, params: params as never }) as Promise<any>;
  // The official facilitator checks expiry against the computer's clock: start the chain at the computer's time.
  await rpc("evm_setNextBlockTimestamp", [Math.floor(Date.now() / 1000)]);
  await rpc("evm_mine");
  const facilitator = await startFacilitator(net.realUrl, net.keys.facilitator, o.ports.facilitator);
  const common = { asset: net.circleUsdc, amount: "10000", facilitatorUrl: facilitator.url };
  const merchant = await startMerchant({ port: o.ports.merchant, payTo: net.who.merchant, ...common });
  const evil = await startMerchant({ port: o.ports.evil, payTo: net.who.attacker, ...common });
  const dir = join(DATA, o.resettable ? "local-fork" : "local-stand-in");
  const policy = policyFor({
    mockUsdc: net.usdc, agentWallet: net.agentWallet, recipients: [net.who.designer, net.who.payroll], merchant: net.who.merchant,
    merchantOrigin: merchant.url, maxTxPerHour: o.resettable ? 5 : 60, agentPerHour: o.resettable ? 5 : 30, ethDirect: true,
  });
  const env = () => gorgetEnv({
    rpcUrl: net.realUrl, safe: net.safe, guard: net.guard, approverKey: net.keys.approver, cosignerKey: net.keys.cosigner,
    agentWallet: net.agentWallet, startBlock: net.safeDeployBlock.toString(), dir, policy,
  });
  if (existsSync(dir)) rmSync(dir, { recursive: true });
  let server: Server | null = await startServer(env(), o.ports.gorget);
  let snap: string | null = o.resettable ? await rpc("evm_snapshot") : null;
  const startGorget = async () => { if (!server) server = await startServer(env(), o.ports.gorget); };
  const stopGorget = async () => { if (server) { await server.stop(); server = null; } };
  return {
    network: o.network, real: net.real, rpcUrl: net.realUrl, safe: net.safe, guard: net.guard, mockUsdc: net.usdc,
    circleUsdc: net.circleUsdc, agentWallet: net.agentWallet, slotWriter: net.slotWriter, drainImpl: net.drainImpl,
    owners: net.owners, ownerAddresses: net.owners.addresses, agentKey: net.keys.agent,
    who: {
      designer: net.who.designer, payroll: net.who.payroll, merchant: net.who.merchant, attacker: net.who.attacker,
      stranger: net.who.stranger, facilitator: net.who.facilitator, owner1: net.owners.addresses[0]!,
      approver: (await import("viem/accounts")).privateKeyToAccount(net.keys.approver).address,
    },
    explorer: null, gorgetUrl: () => server?.url ?? `http://127.0.0.1:${o.ports.gorget}`, merchant, evil, facilitator, policy,
    timeJump: net.timeJump,
    send: (from, to, data) => net.send(from, to, data),
    attackerEoa: net.who.attackerEoa,
    stopGorget, startGorget,
    gorgetOutput: () => server?.output ?? [],
    // A local chain only moves its clock when a block is mined, so while the demo sits idle (or after a snapshot
    // revert) it falls behind the computer's clock. x402 payments are stamped with the computer's time, and Gorget
    // judges their validity window by chain time (AR5), so bring the chain clock up to now before every run.
    syncClock: async () => {
      const latest = Number((await net.real.getBlock()).timestamp);
      await rpc("evm_setNextBlockTimestamp", [Math.max(Math.floor(Date.now() / 1000), latest + 1)]);
      await rpc("evm_mine");
    },
    reset: o.resettable ? async () => {
      await stopGorget();
      if (!(await rpc("evm_revert", [snap]))) throw new Error("local fork: snapshot revert failed");
      snap = await rpc("evm_snapshot");
      if (existsSync(dir)) rmSync(dir, { recursive: true });
      await startGorget();
    } : undefined,
    stop: async () => { await stopGorget(); for (const s of [merchant, evil, facilitator]) await s.stop().catch(() => undefined); net.stop(); },
  };
}
