// Two throw-away local chains for the acceptance suite (ports 8745 / 8746):
//   real: Anvil fork of Base Sepolia at FORK_BLOCK_NUMBER (Safe + guard live here)
//   sim:  Anvil fork of `real` for the Gorget server's simulator (--no-storage-caching, see backend/src/chain.ts)
// Deploys MockUSDC, a 2-of-3 Safe (real SafeProxyFactory + SafeL2 v1.4.1), GorgetGuard and our own
// Bybit-style attacker contracts, then the owners attach the guard with real signatures.
// Anvil dev accounts and keys are public and used on these local chains only.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  createPublicClient, encodeDeployData, encodeFunctionData, getAddress, http, keccak256, parseAbi, parseEther, toHex,
  zeroAddress, type Abi, type Address, type Hex, type PublicClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { Owners, safeAbi } from "./owners.js";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(here, "..", "..");
loadEnv({ path: join(REPO, ".env"), quiet: true });

const BIN = join(homedir(), ".foundry", "bin");
const exe = (n: string) => join(BIN, process.platform === "win32" ? `${n}.exe` : n);
// Safe v1.4.1 on Base Sepolia (safe-deployments commit 7dcfd95; verified in Phase 0).
export const SAFE_L2 = getAddress("0x29fcB43b46531BcA003ddC8FCB67FFE91900C762");
export const PROXY_FACTORY = getAddress("0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67");
export const MULTISEND_CALL_ONLY = getAddress("0x9641d764fc13c8B624c04430C7356C1C7C8102e2");
export const FALLBACK_HANDLER = getAddress("0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99");
export const GUARD_SLOT: Hex = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
// Circle test USDC on Base Sepolia (verified on-chain in Step 14: version "2", 6 decimals, EIP-3009).
export const CIRCLE_USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e");

export const REAL_PORT = 8745, SIM_PORT = 8746;
const MNEMONIC = "test test test test test test test test test test test junk";
const keyOf = (i: number) => toHex(mnemonicToAccount(MNEMONIC, { addressIndex: i }).getHdKey().privateKey!);
const addrOf = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i }).address;

export const erc20Abi = parseAbi([
  "function transfer(address to,uint256 amount) returns (bool)",
  "function approve(address spender,uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function mint(address to,uint256 amount)",
]);
const factoryAbi = parseAbi(["function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns (address)"]);

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(REPO, "contracts", "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

export type Net = {
  real: PublicClient; realUrl: string; simUrl: string;
  safe: Address; usdc: Address; guard: Address; otherGuard: Address; slotWriter: Address; drainImpl: Address;
  agentWallet: Address; circleUsdc: Address;
  safeDeployBlock: bigint;
  owners: Owners;
  keys: { approver: Hex; agent: Hex; cosigner: Hex; facilitator: Hex };
  who: {
    deployer: Address; designer: Address; payroll: Address; attackerEoa: Address; stranger: Address; attacker: Address;
    agent: Address; cosigner: Address; facilitator: Address; merchant: Address;
  };
  send(from: Address, to: Address, data: Hex, value?: bigint): Promise<{ status: "success" | "reverted"; hash: Hex }>;
  timeJump(seconds: number): Promise<void>;
  guardOf(): Promise<Address>;
  slot0(): Promise<Address>;
  stop(): void;
};

async function waitForRpc(c: PublicClient, what: string) {
  for (let i = 0; i < 120; i++) {
    try { await c.getChainId(); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error(`${what} did not start`);
}

export async function startNet(ports: { real?: number; sim?: number } = {}): Promise<Net> {
  const REAL = ports.real ?? REAL_PORT, SIM = ports.sim ?? SIM_PORT;
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL, forkBlock = process.env.FORK_BLOCK_NUMBER;
  if (!rpcUrl || !forkBlock) throw new Error("BASE_SEPOLIA_RPC_URL / FORK_BLOCK_NUMBER missing from .env");
  execFileSync(exe("forge"), ["build", "--quiet"], { cwd: join(REPO, "contracts"), stdio: "inherit" });

  const procs: ChildProcess[] = [];
  const stop = () => { for (const p of procs) if (p.exitCode === null) p.kill(); };
  process.once("exit", stop);
  const realUrl = `http://127.0.0.1:${REAL}`, simUrl = `http://127.0.0.1:${SIM}`;
  try {
    procs.push(spawn(exe("anvil"), ["--fork-url", rpcUrl, "--fork-block-number", forkBlock, "--port", String(REAL), "--silent"], { stdio: "ignore" }));
    const real = createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(realUrl) }) as PublicClient;
    await waitForRpc(real, "real anvil");
    const req = <T>(method: string, params: unknown[]) => real.request({ method: method as never, params: params as never }) as Promise<T>;

    const deployer = addrOf(0), designer = addrOf(7), payroll = addrOf(8), attackerEoa = addrOf(9);
    const label = (l: string) => getAddress(keccak256(toHex(`gorget-acceptance:${l}`)).slice(0, 42));
    const stranger = label("stranger"), attacker = label("attacker");

    const send = async (from: Address, to: Address | null, data: Hex, value = 0n) => {
      const hash = await req<Hex>("eth_sendTransaction", [{ from, ...(to ? { to } : {}), data, value: toHex(value), gas: toHex(15_000_000n) }]);
      const r = await real.waitForTransactionReceipt({ hash, pollingInterval: 20 });
      return { status: r.status, hash, contractAddress: r.contractAddress };
    };
    const deploy = async (file: string, name: string, args: unknown[] = []) => {
      const a = artifact(file, name);
      const r = await send(deployer, null, encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args }));
      if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy ${name} failed`);
      return getAddress(r.contractAddress);
    };

    const usdc = await deploy("MockUSDC.sol", "MockUSDC", [deployer]);
    const ownerKeys = [keyOf(1), keyOf(2), keyOf(3)];
    const ownerAddrs = [addrOf(1), addrOf(2), addrOf(3)];
    const init = encodeFunctionData({ abi: safeAbi, functionName: "setup", args: [ownerAddrs, 2n, zeroAddress, "0x", FALLBACK_HANDLER, zeroAddress, 0n, zeroAddress] });
    const createData = encodeFunctionData({ abi: factoryAbi, functionName: "createProxyWithNonce", args: [SAFE_L2, init, 0n] });
    const ret = await real.call({ account: deployer, to: PROXY_FACTORY, data: createData });
    const safe = getAddress(`0x${ret.data!.slice(-40)}`);
    const safeDeployBlock = (await real.getBlockNumber()) + 1n;
    if ((await send(deployer, PROXY_FACTORY, createData)).status !== "success") throw new Error("Safe deployment failed");
    await send(deployer, usdc, encodeFunctionData({ abi: erc20Abi, functionName: "mint", args: [safe, 1_000_000n * 10n ** 6n] }));
    await send(deployer, safe, "0x", parseEther("10"));

    const owners = new Owners(real, realUrl, ownerKeys, safe);
    const guard = await deploy("GorgetGuard.sol", "GorgetGuard", [safe, addrOf(4), 600n, 3600n]);
    const otherGuard = await deploy("GorgetGuard.sol", "GorgetGuard", [safe, attackerEoa, 0n, 3600n]); // the attacker's own "guard"
    const attach = await owners.execute(await owners.txOf(safe, encodeFunctionData({ abi: safeAbi, functionName: "setGuard", args: [guard] })));
    if (attach.status !== "success") throw new Error(`attaching the guard failed: ${attach.reason}`);
    const slotWriter = await deploy("AttackerSlotWriter.sol", "AttackerSlotWriter");
    const drainImpl = await deploy("DrainImpl.sol", "DrainImpl");

    // AI-agent wallet (spec A16): agent = account 5, Gorget co-signer = account 10 (separate from the approver).
    const agentAddr = addrOf(5), cosignerAddr = addrOf(10);
    const agentWallet = await deploy("GorgetAgentWallet.sol", "GorgetAgentWallet", [agentAddr, cosignerAddr, safe]);
    // Fund it (and the Safe, for top-ups) with Circle test USDC, ON THIS LOCAL FORK ONLY: impersonate USDC's
    // masterMinter, make the deployer a minter, mint.
    const fiat = parseAbi(["function masterMinter() view returns (address)", "function configureMinter(address,uint256) returns (bool)", "function mint(address,uint256) returns (bool)"]);
    const masterMinter = await real.readContract({ address: CIRCLE_USDC, abi: fiat, functionName: "masterMinter" });
    await req("anvil_impersonateAccount", [masterMinter]);
    await req("anvil_setBalance", [masterMinter, toHex(parseEther("1"))]);
    const cfgMinter = await send(masterMinter, CIRCLE_USDC, encodeFunctionData({ abi: fiat, functionName: "configureMinter", args: [deployer, 10_000_000n * 10n ** 6n] }));
    await req("anvil_stopImpersonatingAccount", [masterMinter]);
    if (cfgMinter.status !== "success") throw new Error("configureMinter on the fork failed");
    for (const [to, amount] of [[agentWallet, 100n], [safe, 1_000n]] as const) {
      const m = await send(deployer, CIRCLE_USDC, encodeFunctionData({ abi: fiat, functionName: "mint", args: [to, amount * 10n ** 6n] }));
      if (m.status !== "success") throw new Error("minting Circle test USDC on the fork failed");
    }

    const word = async (slot: Hex) => getAddress(`0x${((await real.getStorageAt({ address: safe, slot })) ?? "0x").slice(-40).padStart(40, "0")}`);
    const guardOf = () => word(GUARD_SLOT);
    if ((await guardOf()) !== guard) throw new Error("guard not attached");

    procs.push(spawn(exe("anvil"), ["--fork-url", realUrl, "--no-storage-caching", "--port", String(SIM), "--silent"], { stdio: "ignore" }));
    const sim = createPublicClient({ chain: baseSepolia, transport: http(simUrl) }) as PublicClient;
    await waitForRpc(sim, "sim anvil");

    return {
      real, realUrl, simUrl, safe, usdc, guard, otherGuard, slotWriter, drainImpl, safeDeployBlock, owners,
      agentWallet, circleUsdc: CIRCLE_USDC,
      keys: { approver: keyOf(4), agent: keyOf(5), cosigner: keyOf(10), facilitator: keyOf(6) },
      who: { deployer, designer, payroll, attackerEoa, stranger, attacker, agent: agentAddr, cosigner: cosignerAddr, facilitator: addrOf(6), merchant: label("weather-merchant") },
      send: async (f, t, d, v) => { const r = await send(f, t, d, v); return { status: r.status, hash: r.hash }; },
      timeJump: async (s) => { await req("evm_increaseTime", [s]); await req("evm_mine", []); },
      guardOf, slot0: () => word("0x0000000000000000000000000000000000000000000000000000000000000000"), stop,
    };
  } catch (e) {
    stop();
    throw e;
  }
}
