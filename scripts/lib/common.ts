// Shared setup for Gorget scripts. LOCAL ANVIL FORK OF BASE SEPOLIA ONLY.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  createPublicClient, createWalletClient, http, toHex, getAddress, hashTypedData, zeroAddress,
  type Address, type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "..", "..");
loadEnv({ path: resolve(REPO_ROOT, ".env"), quiet: true });

// Safe v1.4.1 contracts, verified in Phase 0 against safe-deployments (spec A15).
export const SAFE = {
  safeL2: getAddress("0x29fcB43b46531BcA003ddC8FCB67FFE91900C762"),
  proxyFactory: getAddress("0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67"),
  multiSendCallOnly: getAddress("0x9641d764fc13c8B624c04430C7356C1C7C8102e2"),
  fallbackHandler: getAddress("0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99"),
} as const;
// Storage slots, verified against the v1.4.1 source and recomputed with `cast keccak` (spec A6/A15).
export const SLOT = {
  singleton: toHex(0, { size: 32 }),
  guard: "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8",
  fallbackHandler: "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5",
} as const;

export const RPC_URL = `http://127.0.0.1:${process.env.ANVIL_PORT ?? "8545"}`;
export const BASE_SEPOLIA_CHAIN_ID = 84532;

// Anvil's built-in test accounts (public, well-known mnemonic). Worthless outside a local fork.
const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
function testAccount(index: number) {
  const account = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index });
  const pk = account.getHdKey().privateKey;
  if (!pk) throw new Error(`no key for test account ${index}`);
  return { address: account.address, privateKey: toHex(pk) as Hex, account };
}
export const WHO = {
  deployer: testAccount(0),
  priya: testAccount(1),
  arjun: testAccount(2),
  meera: testAccount(3),
  approver: testAccount(4),
  agent: testAccount(5),
  dev: testAccount(6),
  designer: testAccount(7),
};

export const publicClient = createPublicClient({ chain: baseSepolia, transport: http(RPC_URL) });
export function walletFor(who: { account: ReturnType<typeof testAccount>["account"] }) {
  return createWalletClient({ chain: baseSepolia, transport: http(RPC_URL), account: who.account });
}

/** Fail closed: refuse to run unless we're talking to a LOCAL fork of Base Sepolia. */
export async function assertLocalBaseSepoliaFork() {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(RPC_URL)) throw new Error(`Refusing: RPC ${RPC_URL} is not local`);
  let chainId: number;
  try {
    chainId = await publicClient.getChainId();
  } catch {
    throw new Error(`Anvil is not running at ${RPC_URL}. Start it first (see STEPS.md).`);
  }
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`Refusing: chain id ${chainId}, expected ${BASE_SEPOLIA_CHAIN_ID} (Base Sepolia fork)`);
  // Anvil-only RPC method: proves this is a local dev node, not a real network.
  try {
    await publicClient.request({ method: "anvil_nodeInfo" as never });
  } catch {
    throw new Error("Refusing: RPC does not look like a local Anvil node");
  }
}

export async function readAddressSlot(contract: Address, slot: Hex): Promise<Address> {
  const raw = (await publicClient.getStorageAt({ address: contract, slot })) ?? "0x";
  return getAddress(`0x${raw.slice(-40).padStart(40, "0")}`);
}

// Local deployment record (addresses on the local fork; not secret, git-ignored).
const DEPLOYMENTS = resolve(REPO_ROOT, "deployments", "local.json");
export type LocalDeployments = {
  forkBlock: string; usdc: Address; safe: Address; owners: Address[]; threshold: number;
  guard?: Address; guardApprover?: Address; guardRemovalDelay?: number; guardMaxTtl?: number;
};
export function saveDeployments(d: LocalDeployments) {
  if (!existsSync(dirname(DEPLOYMENTS))) mkdirSync(dirname(DEPLOYMENTS), { recursive: true });
  writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2) + "\n");
}
export function loadDeployments(): LocalDeployments {
  if (!existsSync(DEPLOYMENTS)) throw new Error("deployments/local.json missing: run create-safe first");
  return JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
}

export const usdcAbi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

export const safeAbi = [
  { type: "function", name: "VERSION", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "nonce", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function", name: "getTransactionHash", stateMutability: "view",
    inputs: [
      { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
      { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
      { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
      { name: "_nonce", type: "uint256" },
    ],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function", name: "execTransaction", stateMutability: "payable",
    inputs: [
      { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
      { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
      { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
      { name: "signatures", type: "bytes" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

export const fmtUsdc = (units: bigint) => `${(units / 1_000_000n).toLocaleString("en-US")}.${(units % 1_000_000n).toString().padStart(6, "0").slice(0, 2)} mUSDC`;
export const ok = (msg: string) => console.log(`  ✓ ${msg}`);
export function check(cond: boolean, msg: string) {
  if (!cond) throw new Error(`CHECK FAILED: ${msg}`);
  ok(msg);
}

// GorgetGuard (contracts/src/GorgetGuard.sol): the functions and errors the scripts use.
export const guardAbi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "safeTxHash", type: "bytes32" }, { name: "expiry", type: "uint64" }], outputs: [] },
  { type: "function", name: "approvals", stateMutability: "view", inputs: [{ name: "safeTxHash", type: "bytes32" }], outputs: [{ type: "uint64" }] },
  { type: "function", name: "scheduleRemoval", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "cancelRemoval", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "removalReadyAt", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "removalDelay", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "maxTtl", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "safe", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "approver", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "error", name: "NotApprover", inputs: [] },
  { type: "error", name: "NotSafe", inputs: [] },
  { type: "error", name: "NotApproved", inputs: [] },
  { type: "error", name: "ApprovalExpired", inputs: [] },
  { type: "error", name: "BadExpiry", inputs: [] },
] as const;

/** Fields of a Safe transaction. Gorget only ever uses zero gas/refund fields (rule R0). */
export type SafeTxFields = { to: Address; value: bigint; data: Hex; operation: 0 | 1; nonce: bigint };

/**
 * safeTxHash computed locally (EIP-712), the way the backend will. Type strings checked against
 * Safe v1.4.1 (Safe.sol lines 48-57) and recomputed with `cast keccak`.
 */
export function safeTxHashLocal(safe: Address, tx: SafeTxFields): Hex {
  return hashTypedData({
    domain: { chainId: BASE_SEPOLIA_CHAIN_ID, verifyingContract: safe },
    types: {
      SafeTx: [
        { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
    primaryType: "SafeTx",
    message: {
      to: tx.to, value: tx.value, data: tx.data, operation: tx.operation,
      safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: tx.nonce,
    },
  });
}
