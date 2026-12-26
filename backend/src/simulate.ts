// The simulator (spec A1, A4, A6, A8). Runs a proposed Safe transaction on the backend's private
// Anvil fork and reports exactly what it did. It makes NO decision; rules.ts does that.
//
// Method per call (nothing on the Safe is overridden):
//   1. bring the fork up to date if it's stale (nonce differs from the real chain → anvil_reset)
//   2. evm_snapshot
//   3. read the baseline from storage; compute safeTxHash locally and compare with the Safe's own
//   4. impersonate the guard's approver → guard.approve(h); impersonate `threshold` owners → approveHash(h)
//   5. one owner calls execTransaction with v=1 signatures sorted by owner address (A14)
//   6. trace ONLY that transaction: callTracer (calls, ETH, logs) + prestateTracer diffMode (storage)
//   7. evm_revert in `finally`, always
// Anything unexpected → { ok: false } (callers must treat that as BLOCK).
import {
  concat, decodeErrorResult, encodeFunctionData, getAddress, pad, parseAbi, toHex, zeroAddress,
  type Address, type Hex, type PublicClient,
} from "viem";
import { rpc, type Chains } from "./chain.js";
import {
  GUARD_STORAGE, mappingSlot, readLinkedList, readSafeConfig, safeSlotLabels, safeTxHash, slotHex,
  SAFE_SLOTS, type SafeConfig, type SafeTx,
} from "./safe.js";

// Event topics, computed with `cast keccak "<signature>"` (spec A2) and re-checked in the tests.
export const TOPIC = {
  Transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  Approval: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
  ApprovalForAll: "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31",
  ExecutionSuccess: "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e",
  ExecutionFailure: "0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23",
  // Step 40: Permit2 (Uniswap/permit2 IAllowanceTransfer.sol); owner, token, spender indexed.
  Permit2Approval: "0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b",
  Permit2Permit: "0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec",
} as const;
/** Permit2 (Uniswap/permit2 test/utils/DeployPermit2.sol; code checked on Base Sepolia, 14 Dec 2026). */
export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

const safeAbi = parseAbi([
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
  "function approveHash(bytes32 hashToApprove)",
]);
const guardAbi = parseAbi([
  "function approve(bytes32 safeTxHash, uint64 expiry)",
  "function approver() view returns (address)",
  "function maxTtl() view returns (uint64)",
  "error NotApprover()", "error NotSafe()", "error NotApproved()", "error ApprovalExpired()", "error BadExpiry()",
]);
const revertAbi = [...guardAbi, ...parseAbi(["error Error(string)", "error Panic(uint256)"])];

export type EthMove = { from: Address; to: Address; value: bigint; callType: string };
export type TokenTransfer = { token: Address; from: Address; to: Address; value: bigint; standard: "erc20" | "erc721" };
export type TokenApproval =
  // standard: "erc721" = one NFT (value = token id); absent = ERC-20 (Step 40)
  | { kind: "approval"; token: Address; owner: Address; spender: Address; value: bigint; standard?: "erc20" | "erc721" }
  | { kind: "permit2"; token: Address; owner: Address; spender: Address; value: bigint }
  | { kind: "approvalForAll"; token: Address; owner: Address; spender: Address; approved: boolean };
export type StorageChange = { address: Address; slot: Hex; before: Hex; after: Hex; label: string | null };
export type Timings = Record<string, number>;

export type SimOk = {
  ok: true;
  safeTxHash: Hex;
  forkBlock: bigint;
  forkWasReset: boolean;
  executed: boolean;            // Safe emitted ExecutionSuccess for this hash
  revertReason: string | null;
  ethOut: EthMove[];            // ETH leaving the Safe, from the call trace (A4)
  ethIn: EthMove[];
  safeEthDelta: bigint;         // balance after − before
  tokenTransfers: TokenTransfer[];
  approvals: TokenApproval[];   // approvals granted BY the Safe (A2)
  storageChanges: StorageChange[];
  codeChanges: Address[];
  configBefore: SafeConfig;
  configAfter: SafeConfig;
  owners: Address[];
  modules: Address[];
  unsupported: string[];        // things the simulator could not account for → rules must block
  gasUsed: bigint;
  timingsMs: Timings;
};
export type SimErr = { ok: false; error: string; timingsMs: Timings };
export type SimResult = SimOk | SimErr;

export type SimulatorConfig = {
  chains: Chains;
  guard: Address;          // the GorgetGuard expected on the Safe (or the Safe may have none)
  timeoutMs?: number;      // default 15 s
  maxLagBlocks?: bigint;   // reset the fork if the real chain is this many blocks ahead (default 25 ≈ 5 s on Base)
  execGasLimit?: bigint;   // default 2^24 = 16,777,216 (EIP-7825 Osaka cap)
};

type CallFrame = {
  type: string; from: string; to?: string; value?: string; error?: string; output?: string;
  calls?: CallFrame[];
};
type AccountState = { balance?: string; nonce?: number; code?: string; storage?: Record<string, string> };
type PrestateDiff = { pre: Record<string, AccountState>; post: Record<string, AccountState> };

function timer() {
  const start = performance.now();
  let last = start;
  const t: Timings = {};
  return {
    mark(name: string) { const now = performance.now(); t[name] = Math.round((now - last) * 10) / 10; last = now; },
    done(): Timings { t.total = Math.round((performance.now() - start) * 10) / 10; return t; },
  };
}

export class Simulator {
  private queue: Promise<unknown> = Promise.resolve();
  private dirty = true;            // first run always resets the fork to the real chain's latest block
  private forkBlock = 0n;
  private readonly sim: PublicClient;
  private readonly real: PublicClient;

  constructor(private readonly cfg: SimulatorConfig) {
    this.sim = cfg.chains.sim;
    this.real = cfg.chains.real;
  }

  /** Queue a simulation. Only one runs at a time on the fork (snapshots would collide). Never throws. */
  simulate(safe: Address, tx: SafeTx): Promise<SimResult> {
    const t = timer();
    const run = this.queue.then(() => this.runOne(getAddress(safe), tx, t));
    this.queue = run.catch(() => undefined);
    const timeoutMs = this.cfg.timeoutMs ?? 15_000;
    let to: NodeJS.Timeout | undefined;
    const timeout = new Promise<SimResult>((resolve) => {
      to = setTimeout(() => {
        this.dirty = true; // the late run may still be using the fork; reset it next time
        resolve({ ok: false, error: `simulation timed out after ${timeoutMs} ms`, timingsMs: t.done() });
      }, timeoutMs);
    });
    return Promise.race([run, timeout]).finally(() => clearTimeout(to));
  }

  /** Block the fork was last reset to (0 before the first simulation). */
  get currentForkBlock(): bigint { return this.forkBlock; }

  /** Force a fork reset before the next simulation (e.g. before a demo run). */
  markStale() { this.dirty = true; }

  private async ensureFresh(safe: Address): Promise<boolean> {
    const [realNonce, simNonce, realBlock] = await Promise.all([
      readSafeConfig(this.real, safe).then((c) => c.nonce),
      readSafeConfig(this.sim, safe).then((c) => c.nonce),
      this.real.getBlockNumber(),
    ]);
    const lag = this.cfg.maxLagBlocks ?? 25n;
    if (!this.dirty && realNonce === simNonce && realBlock - this.forkBlock <= lag) return false;
    await rpc(this.sim, "anvil_reset", [{ forking: { jsonRpcUrl: this.cfg.chains.realUrl, blockNumber: Number(realBlock) } }]);
    this.forkBlock = realBlock;
    const after = (await readSafeConfig(this.sim, safe)).nonce;
    if (after !== realNonce) throw new Error(`fork reset failed: sim nonce ${after} ≠ real nonce ${realNonce}`);
    this.dirty = false;
    return true;
  }

  private async send(from: Address, to: Address, data: Hex, gas: bigint, gasPrice?: bigint): Promise<{ hash: Hex; status: string; blockNumber: bigint; gasUsed: bigint; logs: { address: Address; topics: Hex[]; data: Hex }[] }> {
    const hash = await rpc<Hex>(this.sim, "eth_sendTransaction", [{ from, to, data, gas: toHex(gas), value: "0x0", ...(gasPrice !== undefined ? { gasPrice: toHex(gasPrice) } : {}) }]);
    const r = await this.sim.waitForTransactionReceipt({ hash, pollingInterval: 20, timeout: 10_000 });
    return { hash, status: r.status, blockNumber: r.blockNumber, gasUsed: r.gasUsed, logs: r.logs as never };
  }

  private async impersonate(a: Address, list: Address[]) {
    await rpc(this.sim, "anvil_impersonateAccount", [a]);
    list.push(a);
    const bal = await this.sim.getBalance({ address: a });
    if (bal < 10n ** 17n) await rpc(this.sim, "anvil_setBalance", [a, toHex(10n ** 18n)]); // gas money, sim only
  }

  private async runOne(safe: Address, tx: SafeTx, t: ReturnType<typeof timer>): Promise<SimResult> {
    const r = await this.runInner(safe, tx, t);
    r.timingsMs = t.done(); // after `finally`, so it includes the revert step
    return r;
  }

  private async runInner(safe: Address, tx: SafeTx, t: ReturnType<typeof timer>): Promise<SimResult> {
    let snap: Hex | null = null;
    const impersonated: Address[] = [];
    try {
      const forkWasReset = await this.ensureFresh(safe);
      t.mark("freshness");
      snap = await rpc<Hex>(this.sim, "evm_snapshot");

      // --- baseline, straight from storage (A6)
      const code = await this.sim.getCode({ address: safe });
      if (!code || code === "0x") throw new Error("Safe has no code on the fork");
      const configBefore = await readSafeConfig(this.sim, safe);
      if (configBefore.guard !== this.cfg.guard && configBefore.guard !== zeroAddress)
        throw new Error(`unexpected guard on Safe: ${configBefore.guard}`);
      if (tx.nonce !== configBefore.nonce) throw new Error(`tx nonce ${tx.nonce} ≠ Safe nonce ${configBefore.nonce}`);
      const owners = await readLinkedList(this.sim, safe, SAFE_SLOTS.owners);
      const modules = await readLinkedList(this.sim, safe, SAFE_SLOTS.modules);
      if (BigInt(owners.length) !== configBefore.ownerCount) throw new Error("owner list length ≠ ownerCount");
      const threshold = Number(configBefore.threshold);
      if (threshold < 1 || threshold > owners.length) throw new Error(`bad threshold ${threshold}`);

      const h = safeTxHash(safe, tx);
      const hChain = await this.sim.readContract({
        address: safe, abi: safeAbi, functionName: "getTransactionHash",
        args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
      });
      if (hChain !== h) throw new Error(`safeTxHash mismatch: local ${h} ≠ Safe ${hChain}`);
      const safeEthBefore = await this.sim.getBalance({ address: safe });
      t.mark("baseline");

      // --- set up approvals on the fork only (the real guard runs during the simulation)
      if (configBefore.guard !== zeroAddress) {
        const guard = configBefore.guard;
        const approver = await this.sim.readContract({ address: guard, abi: guardAbi, functionName: "approver" });
        const maxTtl = await this.sim.readContract({ address: guard, abi: guardAbi, functionName: "maxTtl" });
        await this.impersonate(approver, impersonated);
        const now = (await this.sim.getBlock()).timestamp;
        const ttl = maxTtl < 60n ? maxTtl : 60n;
        const r = await this.send(approver, guard, encodeFunctionData({ abi: guardAbi, functionName: "approve", args: [h, now + ttl] }), 200_000n);
        if (r.status !== "success") throw new Error("sim: guard.approve failed");
      }
      const signers = [...owners].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(0, threshold);
      const executor = signers[0]!;
      for (const s of signers) {
        await this.impersonate(s, impersonated);
        if (s === executor) continue; // msg.sender == owner counts as approval by itself
        const r = await this.send(s, safe, encodeFunctionData({ abi: safeAbi, functionName: "approveHash", args: [h] }), 200_000n);
        if (r.status !== "success") throw new Error(`sim: approveHash by ${s} failed`);
      }
      // v=1 "approved hash" signatures: r = owner, s = 0, v = 1; ascending owner order (A14).
      const signatures = concat(signers.map((s) => concat([pad(s, { size: 32 }), pad("0x0", { size: 32 }), "0x01"])));
      t.mark("setup");

      // --- execute the real transaction on the fork
      const execData = encodeFunctionData({
        abi: safeAbi, functionName: "execTransaction",
        args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, signatures],
      });
      // Worst case for the Safe: Safe.sol handlePayment pays ETH refunds at min(gasPrice, tx.gasprice), and
      // whoever submits chooses tx.gasprice, so make it at least the Safe tx's gasPrice (same as the Rust simulator).
      const execGas = this.cfg.execGasLimit ?? 16_777_216n; // EIP-7825 (Osaka) tx gas cap, same as the Rust simulator
      let execGasPrice: bigint | undefined;
      if (tx.gasPrice > 0n) {
        const baseFee = (await this.sim.getBlock()).baseFeePerGas ?? 0n;
        execGasPrice = tx.gasPrice > baseFee ? tx.gasPrice : baseFee;
        await rpc(this.sim, "anvil_setBalance", [executor, toHex(execGas * execGasPrice + 10n ** 18n)]); // sim only
      }
      const rc = await this.send(executor, safe, execData, execGas, execGasPrice);
      t.mark("execute");

      // --- trace only that transaction
      const [callTrace, diff] = await Promise.all([
        rpc<CallFrame>(this.sim, "debug_traceTransaction", [rc.hash, { tracer: "callTracer", tracerConfig: { withLog: true } }]),
        rpc<PrestateDiff>(this.sim, "debug_traceTransaction", [rc.hash, { tracer: "prestateTracer", tracerConfig: { diffMode: true } }]),
      ]);
      t.mark("trace");

      // --- analyse
      const unsupported: string[] = [];
      const ethOut: EthMove[] = [], ethIn: EthMove[] = [];
      const walk = (f: CallFrame, reverted: boolean) => {
        const rev = reverted || !!f.error;
        const type = f.type.toUpperCase();
        const value = BigInt(f.value ?? "0x0");
        if (!rev && value > 0n && type !== "DELEGATECALL" && type !== "STATICCALL") {
          if (type === "CALLCODE") unsupported.push("CALLCODE with value");
          const move = { from: getAddress(f.from), to: getAddress(f.to ?? zeroAddress), value, callType: type };
          if (move.from === safe) ethOut.push(move);
          if (move.to === safe) ethIn.push(move);
        }
        for (const c of f.calls ?? []) walk(c, rev);
      };
      walk(callTrace, false);

      const tokenTransfers: TokenTransfer[] = [];
      const approvals: TokenApproval[] = [];
      let executed = false, innerFailed = false;
      const addrTopic = (x: Hex | undefined) => getAddress(`0x${(x ?? "0x").slice(-40).padStart(40, "0")}`);
      for (const log of rc.logs) {
        const [t0, t1, t2, t3] = log.topics;
        const token = getAddress(log.address);
        if (t0 === TOPIC.Transfer) {
          if (log.topics.length === 3) tokenTransfers.push({ token, from: addrTopic(t1), to: addrTopic(t2), value: BigInt(log.data), standard: "erc20" });
          else if (log.topics.length === 4) tokenTransfers.push({ token, from: addrTopic(t1), to: addrTopic(t2), value: BigInt(t3!), standard: "erc721" });
          else unsupported.push(`unrecognised Transfer log from ${token}`);
        } else if (t0 === TOPIC.Approval) {
          const owner = addrTopic(t1);
          if (owner !== safe) continue;
          if (log.topics.length === 4) approvals.push({ kind: "approval", standard: "erc721", token, owner, spender: addrTopic(t2), value: BigInt(t3!) });
          else if (log.topics.length === 3 && log.data.length === 66) approvals.push({ kind: "approval", standard: "erc20", token, owner, spender: addrTopic(t2), value: BigInt(log.data) });
          else unsupported.push(`unrecognised Approval log from ${token}`);
        } else if (t0 === TOPIC.ApprovalForAll) {
          const owner = addrTopic(t1);
          if (owner !== safe) continue;
          if (log.topics.length === 3 && log.data.length === 66) approvals.push({ kind: "approvalForAll", token, owner, spender: addrTopic(t2), approved: BigInt(log.data) !== 0n });
          else unsupported.push(`unrecognised ApprovalForAll log from ${token}`);
        } else if (token === PERMIT2 && (t0 === TOPIC.Permit2Approval || t0 === TOPIC.Permit2Permit)) {
          const owner = addrTopic(t1);
          if (owner !== safe) continue;
          const len = t0 === TOPIC.Permit2Approval ? 2 + 128 : 2 + 192;
          if (log.topics.length === 4 && log.data.length === len) approvals.push({ kind: "permit2", token: addrTopic(t2), owner, spender: addrTopic(t3), value: BigInt(log.data.slice(0, 66)) });
          else unsupported.push("unrecognised Permit2 approval log");
        } else if (token === safe && t0 === TOPIC.ExecutionSuccess && t1 === h) {
          executed = true;
        } else if (token === safe && t0 === TOPIC.ExecutionFailure && t1 === h) {
          innerFailed = true;
        }
      }
      executed = executed && rc.status === "success";

      let revertReason: string | null = null;
      if (rc.status !== "success") revertReason = decodeRevert(callTrace);
      else if (innerFailed) revertReason = "inner call failed (ExecutionFailure)";
      else if (!executed) revertReason = "no ExecutionSuccess event";

      // Storage diff: prestateTracer names the touched slots; confirm each with real storage reads
      // at the blocks before/after, and keep only slots whose value really changed.
      const configAfter = await readSafeConfig(this.sim, safe);
      const ownersAfter = await readLinkedList(this.sim, safe, SAFE_SLOTS.owners).catch(() => [] as Address[]);
      const modulesAfter = await readLinkedList(this.sim, safe, SAFE_SLOTS.modules).catch(() => [] as Address[]);
      const labels = safeSlotLabels([...new Set([...owners, ...ownersAfter])], [...new Set([...modules, ...modulesAfter])]);
      const guardLabels = new Map<string, string>([
        [mappingSlot(h, GUARD_STORAGE.approvals, "bytes32"), "approvals[thisTx]"],
        [slotHex(GUARD_STORAGE.removalReadyAt), "removalReadyAt"],
      ]);
      const storageChanges: StorageChange[] = [];
      const codeChanges: Address[] = [];
      const before = { blockNumber: rc.blockNumber - 1n }, after = { blockNumber: rc.blockNumber };
      const reads: Promise<void>[] = [];
      for (const addrKey of new Set([...Object.keys(diff.pre ?? {}), ...Object.keys(diff.post ?? {})])) {
        const address = getAddress(addrKey);
        const pre = diff.pre?.[addrKey] ?? {}, post = diff.post?.[addrKey] ?? {};
        if (post.code !== undefined && (pre.code ?? "0x") !== post.code) codeChanges.push(address);
        for (const slot of new Set([...Object.keys(pre.storage ?? {}), ...Object.keys(post.storage ?? {})])) {
          const s = pad(slot as Hex, { size: 32 });
          reads.push((async () => {
            const [b, a] = await Promise.all([
              this.sim.getStorageAt({ address, slot: s, ...before }), this.sim.getStorageAt({ address, slot: s, ...after }),
            ]);
            const bw = pad(b ?? "0x0", { size: 32 }), aw = pad(a ?? "0x0", { size: 32 });
            if (bw === aw) return;
            const label = address === safe ? labels.get(s) ?? null : address === configBefore.guard ? guardLabels.get(s) ?? null : null;
            storageChanges.push({ address, slot: s, before: bw, after: aw, label });
          })());
        }
      }
      await Promise.all(reads);
      storageChanges.sort((x, y) => (x.address + x.slot).localeCompare(y.address + y.slot));

      const safeEthAfter = await this.sim.getBalance({ address: safe });
      const safeEthDelta = safeEthAfter - safeEthBefore;
      const traced = ethIn.reduce((s, m) => s + m.value, 0n) - ethOut.reduce((s, m) => s + m.value, 0n);
      if (traced !== safeEthDelta) unsupported.push(`Safe ETH change ${safeEthDelta} ≠ traced transfers ${traced}`);
      t.mark("analyse");

      return {
        ok: true, safeTxHash: h, forkBlock: this.forkBlock, forkWasReset, executed, revertReason,
        ethOut, ethIn, safeEthDelta, tokenTransfers, approvals, storageChanges, codeChanges,
        configBefore, configAfter, owners, modules, unsupported, gasUsed: rc.gasUsed, timingsMs: {},
      } satisfies SimOk;
    } catch (e) {
      return { ok: false, error: (e as Error).message.split("\n")[0] ?? "error", timingsMs: {} };
    } finally {
      for (const a of impersonated) await rpc(this.sim, "anvil_stopImpersonatingAccount", [a]).catch(() => undefined);
      if (snap) {
        const reverted = await rpc<boolean>(this.sim, "evm_revert", [snap]).catch(() => false);
        if (!reverted) this.dirty = true;
      } else {
        this.dirty = true;
      }
      t.mark("revert");
    }
  }
}

function decodeRevert(root: CallFrame): string {
  const out = (root.output ?? "0x") as Hex;
  if (out.length >= 10) {
    try {
      const d = decodeErrorResult({ abi: revertAbi, data: out });
      if (d.errorName === "Error") return String(d.args?.[0]);
      if (d.errorName === "Panic") return `Panic(${String(d.args?.[0])})`;
      return d.errorName;
    } catch { /* unknown error data */ }
    return `revert ${out.slice(0, 10)}`;
  }
  return root.error ?? "reverted";
}
