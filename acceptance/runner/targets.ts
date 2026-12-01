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
  const policy = policyFor({ mockUsdc: dep.mockUsdc, agentWallet: dep.agentWallet, recipients: [who.designer, who.payroll], merchant: who.merchant, merchantOrigin: merchant.url, maxTxPerHour: 60, agentPerHour: 30, ethDirect: true });
  const server: Server = await startServer(gorgetEnv({
    rpcUrl, safe: dep.safe, guard: dep.guard, approverKey: envKey("APPROVER_PRIVATE_KEY"), cosignerKey: envKey("GORGET_COSIGNER_PRIVATE_KEY"),
    agentWallet: dep.agentWallet, startBlock: String(dep.safeDeployBlock), dir: join(DATA, "public"), policy,
  }), ports.gorget);
  const ownerKeys = [envKey("OWNER1_PRIVATE_KEY"), envKey("OWNER2_PRIVATE_KEY"), envKey("OWNER3_PRIVATE_KEY")];
  const EXPLORER = "https://sepolia.basescan.org";
  return {
    network: "Base Sepolia", real, rpcUrl, safe: dep.safe, guard: dep.guard, mockUsdc: dep.mockUsdc, circleUsdc: CIRCLE_USDC,
    agentWallet: dep.agentWallet, slotWriter: dep.attackerSlotWriter, drainImpl: dep.drainImpl,
    owners: new Owners(real, rpcUrl, ownerKeys, dep.safe), ownerAddresses: dep.owners, agentKey: envKey("AGENT_PRIVATE_KEY"),
    who, explorer: (k, h) => `${EXPLORER}/${k}/${h}`, gorgetUrl: () => server.url, merchant, evil, facilitator, policy,
    stop: async () => { await server.stop(); for (const s of [merchant, evil, facilitator]) await s.stop().catch(() => undefined); },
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
