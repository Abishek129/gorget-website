// Safe v1.4.1 helpers: safeTxHash and reading settings STRAIGHT FROM STORAGE (spec A6),
// never through getters (after a slot-0 hijack, getters run attacker code).
import {
  encodeAbiParameters, getAddress, hashTypedData, keccak256, pad, toHex, zeroAddress,
  type Address, type Hex, type PublicClient,
} from "viem";
import { BASE_SEPOLIA_CHAIN_ID } from "./chain.js";

// Safe v1.4.1 on Base Sepolia (safe-deployments commit 7dcfd95; code hashes verified in Phase 0).
export const SAFE_L2 = getAddress("0x29fcB43b46531BcA003ddC8FCB67FFE91900C762");
export const MULTISEND_CALL_ONLY = getAddress("0x9641d764fc13c8B624c04430C7356C1C7C8102e2");

// SafeStorage.sol v1.4.1 layout (spec A15) + the two hashed slots (GuardManager / FallbackManager).
export const SAFE_SLOTS = {
  singleton: 0n, modules: 1n, owners: 2n, ownerCount: 3n, threshold: 4n, nonce: 5n,
  deprecatedDomainSeparator: 6n, signedMessages: 7n, approvedHashes: 8n,
} as const;
export const GUARD_SLOT: Hex = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
export const FALLBACK_HANDLER_SLOT: Hex = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
export const SENTINEL = getAddress("0x0000000000000000000000000000000000000001");

// GorgetGuard layout (`forge inspect GorgetGuard storageLayout`): approvals = slot 0, removalReadyAt = slot 1.
export const GUARD_STORAGE = { approvals: 0n, removalReadyAt: 1n } as const;

export type SafeTx = {
  to: Address; value: bigint; data: Hex; operation: number;
  safeTxGas: bigint; baseGas: bigint; gasPrice: bigint; gasToken: Address; refundReceiver: Address;
  nonce: bigint;
};

/** EIP-712 safeTxHash. Type strings checked against Safe.sol v1.4.1 lines 48–57 and `cast keccak`. */
export function safeTxHash(safe: Address, tx: SafeTx, chainId = BASE_SEPOLIA_CHAIN_ID): Hex {
  if (tx.operation !== 0 && tx.operation !== 1) throw new Error(`invalid operation ${tx.operation}`);
  return hashTypedData({
    domain: { chainId, verifyingContract: safe },
    types: {
      SafeTx: [
        { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
    primaryType: "SafeTx",
    message: { ...tx, operation: tx.operation },
  });
}

export const slotHex = (n: bigint): Hex => toHex(n, { size: 32 });

/** Storage slot of `mapping(keyType => …)` entry at mapping slot `base`: keccak256(abi.encode(key, base)). */
export function mappingSlot(key: Address | Hex, base: bigint, keyType: "address" | "bytes32" = "address"): Hex {
  return keccak256(encodeAbiParameters([{ type: keyType }, { type: "uint256" }], [key as never, base]));
}

type BlockRef = { blockNumber?: bigint };
async function word(c: PublicClient, addr: Address, slot: Hex, at: BlockRef = {}): Promise<Hex> {
  const v = await c.getStorageAt({ address: addr, slot, ...at });
  return pad(v ?? "0x0", { size: 32 });
}
const asAddress = (w: Hex): Address => getAddress(`0x${w.slice(-40)}`);

export type SafeConfig = {
  singleton: Address; ownerCount: bigint; threshold: bigint; nonce: bigint;
  guard: Address; fallbackHandler: Address;
};

export async function readSafeConfig(c: PublicClient, safe: Address, at: BlockRef = {}): Promise<SafeConfig> {
  const [s0, s3, s4, s5, g, f] = await Promise.all([
    word(c, safe, slotHex(SAFE_SLOTS.singleton), at), word(c, safe, slotHex(SAFE_SLOTS.ownerCount), at),
    word(c, safe, slotHex(SAFE_SLOTS.threshold), at), word(c, safe, slotHex(SAFE_SLOTS.nonce), at),
    word(c, safe, GUARD_SLOT, at), word(c, safe, FALLBACK_HANDLER_SLOT, at),
  ]);
  return {
    singleton: asAddress(s0), ownerCount: BigInt(s3), threshold: BigInt(s4), nonce: BigInt(s5),
    guard: asAddress(g), fallbackHandler: asAddress(f),
  };
}

/**
 * Walk a Safe linked list (owners: slot 2, modules: slot 1) from the sentinel, in storage.
 * Throws (fail closed) on loops or absurd length.
 */
export async function readLinkedList(c: PublicClient, safe: Address, base: bigint, max = 50, at: BlockRef = {}): Promise<Address[]> {
  const out: Address[] = [];
  let cur = SENTINEL;
  for (let i = 0; i <= max; i++) {
    const next = asAddress(await word(c, safe, mappingSlot(cur, base), at));
    if (next === SENTINEL) return out;
    if (next === zeroAddress) {
      if (i === 0) return out; // empty list (modules never initialised)
      throw new Error(`broken linked list at slot ${base}: ${cur} points to 0`);
    }
    if (out.includes(next)) throw new Error(`loop in linked list at slot ${base}`);
    out.push(next);
    cur = next;
  }
  throw new Error(`linked list at slot ${base} longer than ${max}`);
}

/** Human-readable names for known Safe slots (for the website). Unknown slots stay unnamed. */
export function safeSlotLabels(owners: Address[], modules: Address[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const [name, n] of Object.entries(SAFE_SLOTS)) m.set(slotHex(n), name);
  m.set(GUARD_SLOT, "guard");
  m.set(FALLBACK_HANDLER_SLOT, "fallbackHandler");
  for (const o of [SENTINEL, ...owners]) m.set(mappingSlot(o, SAFE_SLOTS.owners), `owners[${o}]`);
  for (const o of [SENTINEL, ...modules]) m.set(mappingSlot(o, SAFE_SLOTS.modules), `modules[${o}]`);
  return m;
}
