// Policy: one JSON file per Safe (spec 7.2 + A13), validated at load time. Invalid → refuse to start.
// Dollar amounts are WHOLE dollars in the file and integer micro-dollars (bigint) in code. No floats.
import { readFileSync } from "node:fs";
import { getAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed 20-byte address")
  .transform((a) => getAddress(a))
  .refine((a) => a !== zeroAddress, "zero address not allowed");
const dollars = z.number().int("whole dollars only").nonnegative().max(1_000_000_000_000);

export const PolicyFile = z.object({
  maxPerTxUsdc: dollars,
  dailyCapUsdc: dollars,
  maxTxPerHour: z.number().int().min(0).max(10_000),
  ethPriceUsd: dollars.positive(),
  tokens: z.array(z.object({
    symbol: z.string().min(1).max(16),
    address,
    decimals: z.number().int().min(0).max(36),
    priceUsd: dollars.positive(),
  }).strict()),
  allowedRecipients: z.array(address),
  allowedDelegatecallTargets: z.array(address),
  allowedSpenders: z.array(address).default([]),
  approvalTtlSeconds: z.number().int().min(10).max(3600),
  // Step 40, R14: optional cap (whole dollars) on any priced allowance the Safe grants.
  maxApprovalUsd: dollars.optional(),
  // AI-agent section (spec A16): implemented only in the Rust backend (gorget-rs). This TS reference
  // covers the treasury path and ignores it.
  agent: z.unknown().optional(),
}).strict();
export type PolicyFile = z.input<typeof PolicyFile>;

export const MICRO = 1_000_000n; // 1 USD = 1,000,000 micro-USD

export type TokenInfo = { symbol: string; address: Address; decimals: number; priceMicroUsd: bigint };
export type Policy = {
  maxPerTxMicroUsd: bigint;
  dailyCapMicroUsd: bigint;
  maxTxPerHour: number;
  ethPriceMicroUsd: bigint;
  tokens: Map<Address, TokenInfo>;
  allowedRecipients: Set<Address>;
  allowedDelegatecallTargets: Set<Address>;
  allowedSpenders: Set<Address>;
  approvalTtlSeconds: number;
  maxApprovalMicroUsd: bigint | null;
};

export function parsePolicy(raw: unknown): Policy {
  const p = PolicyFile.parse(raw);
  const tokens = new Map<Address, TokenInfo>();
  for (const t of p.tokens) {
    if (tokens.has(t.address)) throw new Error(`policy: token ${t.address} listed twice`);
    tokens.set(t.address, { symbol: t.symbol, address: t.address, decimals: t.decimals, priceMicroUsd: BigInt(t.priceUsd) * MICRO });
  }
  return {
    maxPerTxMicroUsd: BigInt(p.maxPerTxUsdc) * MICRO,
    dailyCapMicroUsd: BigInt(p.dailyCapUsdc) * MICRO,
    maxTxPerHour: p.maxTxPerHour,
    ethPriceMicroUsd: BigInt(p.ethPriceUsd) * MICRO,
    tokens,
    allowedRecipients: new Set(p.allowedRecipients),
    allowedDelegatecallTargets: new Set(p.allowedDelegatecallTargets),
    allowedSpenders: new Set(p.allowedSpenders),
    approvalTtlSeconds: p.approvalTtlSeconds,
    maxApprovalMicroUsd: p.maxApprovalUsd === undefined ? null : BigInt(p.maxApprovalUsd) * MICRO,
  };
}

export function loadPolicy(path: string): Policy {
  return parsePolicy(JSON.parse(readFileSync(path, "utf8")));
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Token amount → micro-USD, rounded UP (errors only ever make Gorget stricter). */
export function tokenToMicroUsd(amount: bigint, t: TokenInfo): bigint {
  return ceilDiv(amount * t.priceMicroUsd, 10n ** BigInt(t.decimals));
}
/** Wei → micro-USD at the policy's fixed ETH price (prototype simplification), rounded UP. */
export function weiToMicroUsd(wei: bigint, p: Policy): bigint {
  return ceilDiv(wei * p.ethPriceMicroUsd, 10n ** 18n);
}
