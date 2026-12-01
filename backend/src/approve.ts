// Writes Gorget approvals to the GorgetGuard on the REAL chain (spec 7.5).
import { createWalletClient, http, parseAbi, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { BASE_SEPOLIA_CHAIN_ID } from "./chain.js";

export const guardAbi = parseAbi([
  "function approve(bytes32 safeTxHash, uint64 expiry)",
  "function approvals(bytes32) view returns (uint64)",
  "function safe() view returns (address)",
  "function approver() view returns (address)",
  "function maxTtl() view returns (uint64)",
  "function removalReadyAt() view returns (uint64)",
  "event RemovalScheduled(uint64 readyAt)",
]);

export class Approver {
  readonly address: Address;
  private readonly account: PrivateKeyAccount;
  private readonly wallet: WalletClient;

  constructor(private readonly real: PublicClient, realUrl: string, key: Hex, private readonly guard: Address) {
    this.account = privateKeyToAccount(key);
    this.address = this.account.address;
    this.wallet = createWalletClient({ chain: baseSepolia, transport: http(realUrl, { timeout: 15_000, retryCount: 0 }), account: this.account });
  }

  /** Send guard.approve(h, expiry) and wait until it is mined. Throws on any failure. */
  async approve(safeTxHash: Hex, expiry: bigint): Promise<{ txHash: Hex; confirmMs: number }> {
    const chainId = await this.real.getChainId();
    if (chainId !== BASE_SEPOLIA_CHAIN_ID) throw new Error(`refusing to approve on chain ${chainId}`);
    const start = performance.now();
    const txHash = await this.wallet.writeContract({
      chain: baseSepolia, account: this.account, address: this.guard, abi: guardAbi, functionName: "approve", args: [safeTxHash, expiry],
    });
    const r = await this.real.waitForTransactionReceipt({ hash: txHash, pollingInterval: 50, timeout: 30_000 });
    if (r.status !== "success") throw new Error(`approval tx ${txHash} reverted`);
    const stored = await this.real.readContract({ address: this.guard, abi: guardAbi, functionName: "approvals", args: [safeTxHash], blockNumber: r.blockNumber });
    if (stored !== expiry) throw new Error("approval not stored as expected");
    return { txHash, confirmMs: Math.round((performance.now() - start) * 10) / 10 };
  }
}
