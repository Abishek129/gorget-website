// Safe owners signing with their REAL keys (EIP-712, like Safe{Wallet}), sorted by owner address
// (A14), and submitting execTransaction to the chain. Independent of any Gorget backend code.
import {
  BaseError, ContractFunctionRevertedError, concat, createWalletClient, http, parseAbi, zeroAddress,
  type Address, type Hex, type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

export type SafeTx = {
  to: Address; value: bigint; data: Hex; operation: 0 | 1;
  safeTxGas: bigint; baseGas: bigint; gasPrice: bigint; gasToken: Address; refundReceiver: Address; nonce: bigint;
};

export const safeAbi = parseAbi([
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "function nonce() view returns (uint256)",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function setGuard(address guard)",
  "function addOwnerWithThreshold(address owner, uint256 _threshold)",
  "function enableModule(address module)",
]);
export const guardAbi = parseAbi([
  "function approve(bytes32 safeTxHash, uint64 expiry)",
  "function approvals(bytes32) view returns (uint64)",
  "function scheduleRemoval()",
  "function cancelRemoval()",
  "function removalReadyAt() view returns (uint64)",
  "error NotApprover()", "error NotSafe()", "error NotApproved()", "error ApprovalExpired()", "error BadExpiry()",
]);

// Safe v1.4.1 EIP-712 types (Safe.sol lines 48–57; checked with `cast keccak` in Phase 3).
const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" }, { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" }, { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export type ExecResult = { status: "success" | "reverted"; reason: string | null; txHash: Hex; signatures: Hex };

export class Owners {
  private readonly accounts: PrivateKeyAccount[];

  constructor(private readonly client: PublicClient, private readonly rpcUrl: string, keys: Hex[], private readonly safe: Address) {
    this.accounts = keys.map((k) => privateKeyToAccount(k));
  }

  get addresses(): Address[] { return this.accounts.map((a) => a.address); }

  /** `count` owners sign the tx (EIP-712); signatures concatenated in ascending owner order (GS026 otherwise). */
  async sign(tx: SafeTx, count = 2): Promise<Hex> {
    const signers = this.accounts.slice(0, count).sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
    const sigs = await Promise.all(signers.map((a) => a.signTypedData({
      domain: { chainId: baseSepolia.id, verifyingContract: this.safe }, types: SAFE_TX_TYPES, primaryType: "SafeTx", message: tx,
    })));
    return concat(sigs);
  }

  /** Sign (unless signatures are given) and submit. Never throws on a revert: it is mined and reported. */
  async execute(tx: SafeTx, signatures?: Hex): Promise<ExecResult> {
    const sigs = signatures ?? (await this.sign(tx));
    const submitter = this.accounts[0]!;
    const args = [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, sigs] as const;
    let reason: string | null = null;
    try {
      await this.client.simulateContract({ account: submitter, address: this.safe, abi: [...safeAbi, ...guardAbi], functionName: "execTransaction", args });
    } catch (e) {
      const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
      if (!(r instanceof ContractFunctionRevertedError)) throw e; // RPC problem, not a revert
      reason = r.data?.errorName && r.data.errorName !== "Error" ? r.data.errorName : (r.reason ?? "reverted");
    }
    const wallet = createWalletClient({ chain: baseSepolia, transport: http(this.rpcUrl), account: submitter });
    // Fixed gas skips estimation, so a reverting tx is still mined and visible on-chain.
    const txHash = await wallet.writeContract({ address: this.safe, abi: safeAbi, functionName: "execTransaction", args, gas: 3_000_000n });
    const rc = await this.client.waitForTransactionReceipt({ hash: txHash, pollingInterval: 20 });
    return { status: rc.status, reason: rc.status === "success" ? null : reason, txHash, signatures: sigs };
  }

  async txOf(to: Address, data: Hex, operation: 0 | 1 = 0, value = 0n): Promise<SafeTx> {
    const nonce = await this.client.readContract({ address: this.safe, abi: safeAbi, functionName: "nonce" });
    return { to, value, data, operation, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce };
  }
}
