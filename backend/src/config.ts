// Backend configuration from environment variables. Invalid or missing → refuse to start.
// The approver key is read here and handed to the Approver only; it is never logged or returned.
import { resolve } from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte hex address").transform((a) => getAddress(a));
const url = z.string().regex(/^https?:\/\/[^\s]+$/, "must be an http(s) URL");

const Env = z.object({
  REAL_RPC_URL: url,
  SIM_RPC_URL: url,
  SAFE_ADDRESS: address,
  GUARD_ADDRESS: address,
  APPROVER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a 32-byte hex private key"),
  POLICY_FILE: z.string().min(1),
  LEDGER_START_BLOCK: z.string().regex(/^\d+$/, "must be a block number").transform((b) => BigInt(b)),
  CHECK_LOG: z.string().min(1).default("data/checks.log"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
});

export type Config = {
  realRpcUrl: string; simRpcUrl: string; safe: Address; guard: Address;
  approverKey: Hex; policyFile: string; ledgerStartBlock: bigint; checkLog: string; host: string; port: number;
};

/** `baseDir`: where relative POLICY_FILE / CHECK_LOG paths are resolved (the backend folder). */
export function loadConfig(env: NodeJS.ProcessEnv, baseDir: string): Config {
  const r = Env.safeParse(env);
  if (!r.success) {
    // Name the bad settings, never echo their values (one of them is a private key).
    const issues = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid configuration: ${issues}`);
  }
  const e = r.data;
  return {
    realRpcUrl: e.REAL_RPC_URL, simRpcUrl: e.SIM_RPC_URL, safe: e.SAFE_ADDRESS, guard: e.GUARD_ADDRESS,
    approverKey: e.APPROVER_PRIVATE_KEY as Hex,
    policyFile: resolve(baseDir, e.POLICY_FILE), ledgerStartBlock: e.LEDGER_START_BLOCK, checkLog: resolve(baseDir, e.CHECK_LOG),
    host: e.HOST, port: e.PORT,
  };
}
