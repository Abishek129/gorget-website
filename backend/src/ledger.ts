// Spending history (spec A7), rebuilt from the REAL chain, so a restart can't forget anything.
//  - Source: the Safe's ExecutionSuccess AND ExecutionFailure events (a failed execution still uses
//    a nonce and can still pay a gas refund).
//  - Outflow per execution is the ACTUAL one: tokens from the receipt's Transfer logs, ETH from a
//    call trace of the real transaction. Anything that can't be priced → sync fails → callers block.
//  - Time is chain time (block timestamps), so the local clock-jump scenarios work.
import { getAddress, type Address, type Hex, type PublicClient } from "viem";
import { rpc } from "./chain.js";
import { tokenToMicroUsd, weiToMicroUsd, type Policy } from "./policy.js";
import type { LedgerSummary } from "./rules.js";
import { TOPIC } from "./simulate.js";

export type LedgerEntry = {
  safeTxHash: Hex; txHash: Hex; blockNumber: bigint; timestamp: bigint;
  success: boolean; outflowMicroUsd: bigint;
};

type CallFrame = { type: string; from: string; to?: string; value?: string; error?: string; calls?: CallFrame[] };
type RawLog = { address: string; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex; logIndex: Hex };

const DAY = 86_400n, HOUR = 3_600n;

/** Lowest block in [lo, hi] for which `pred` is true (pred must be monotone: false…false,true…true). */
async function lowestTrue(lo: bigint, hi: bigint, pred: (b: bigint) => Promise<boolean>): Promise<bigint> {
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (await pred(mid)) hi = mid; else lo = mid + 1n;
  }
  return lo;
}

export class Ledger {
  private entries = new Map<Hex, LedgerEntry>(); // key: real tx hash
  private nextBlock: bigint | null = null;
  private latestTimestamp = 0n;
  lastSyncedBlock: bigint | null = null;

  constructor(
    private readonly real: PublicClient,
    private readonly safe: Address,
    private readonly policy: Policy,
    // startBlock: a block at or before the Safe's deployment (LEDGER_START_BLOCK). Safe events can't be
    // older, so scanning starts here. Verified in init(): the Safe must have NO code one block earlier.
    private readonly opts: { startBlock: bigint; chunkBlocks?: bigint },
  ) {}

  /** Prove startBlock is not after the Safe's deployment, then do the first sync. Throws → refuse to start. */
  async init(): Promise<void> {
    if (this.opts.startBlock > 0n) {
      const before = await this.real.getCode({ address: this.safe, blockNumber: this.opts.startBlock - 1n });
      if (before && before !== "0x") throw new Error(`LEDGER_START_BLOCK ${this.opts.startBlock} is after the Safe was deployed`);
    }
    await this.sync();
  }

  /** Bring the history up to the latest block. Throws on any problem (callers then block). */
  async sync(): Promise<void> {
    const latest = await this.real.getBlock({ blockTag: "latest" });
    this.latestTimestamp = latest.timestamp;
    if (this.nextBlock === null) this.nextBlock = await this.startBlock(latest.number, latest.timestamp);
    const chunk = this.opts.chunkBlocks ?? 2_000n;
    for (let from = this.nextBlock; from <= latest.number; from += chunk) {
      const to = from + chunk - 1n < latest.number ? from + chunk - 1n : latest.number;
      const logs = await rpc<RawLog[]>(this.real, "eth_getLogs", [{
        address: this.safe, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`,
        topics: [[TOPIC.ExecutionSuccess, TOPIC.ExecutionFailure]],
      }]);
      for (const log of logs) await this.record(log);
      this.nextBlock = to + 1n;
    }
    this.lastSyncedBlock = latest.number;
    for (const [k, e] of this.entries) if (e.timestamp + DAY < this.latestTimestamp) this.entries.delete(k);
  }

  summary(): LedgerSummary {
    let spent = 0n, count = 0;
    for (const e of this.entries.values()) {
      if (e.timestamp + DAY > this.latestTimestamp) spent += e.outflowMicroUsd;
      if (e.timestamp + HOUR > this.latestTimestamp) count++;
    }
    return { spent24hMicroUsd: spent, txCountLastHour: count };
  }

  recent(): LedgerEntry[] {
    return [...this.entries.values()].sort((a, b) => Number(b.blockNumber - a.blockNumber));
  }

  /** First block worth scanning: the first block of the last 24 h, but never before startBlock. */
  private async startBlock(latest: bigint, now: bigint): Promise<bigint> {
    const cutoff = now > DAY ? now - DAY : 0n;
    // Only block headers are read (every node keeps them), never old state.
    return lowestTrue(this.opts.startBlock, latest, async (b) => (await this.real.getBlock({ blockNumber: b })).timestamp >= cutoff);
  }

  private async record(log: RawLog): Promise<void> {
    const txHash = log.transactionHash;
    if (this.entries.has(txHash)) throw new Error(`more than one Safe execution in tx ${txHash} (not supported)`);
    const success = log.topics[0] === TOPIC.ExecutionSuccess;
    const [receipt, trace] = await Promise.all([
      this.real.getTransactionReceipt({ hash: txHash }),
      rpc<CallFrame>(this.real, "debug_traceTransaction", [txHash, { tracer: "callTracer" }]),
    ]);
    const safeExecs = receipt.logs.filter((l) => getAddress(l.address) === this.safe
      && (l.topics[0] === TOPIC.ExecutionSuccess || l.topics[0] === TOPIC.ExecutionFailure));
    if (safeExecs.length !== 1) throw new Error(`more than one Safe execution in tx ${txHash} (not supported)`);

    let outflow = 0n;
    for (const l of receipt.logs) {
      if (l.topics[0] !== TOPIC.Transfer) continue;
      const from = getAddress(`0x${(l.topics[1] ?? "0x").slice(-40).padStart(40, "0")}`);
      const to = getAddress(`0x${(l.topics[2] ?? "0x").slice(-40).padStart(40, "0")}`);
      if (from !== this.safe || to === this.safe) continue;
      const info = this.policy.tokens.get(getAddress(l.address));
      if (l.topics.length !== 3 || !info) throw new Error(`unpriceable outflow of ${l.address} in tx ${txHash}`);
      outflow += tokenToMicroUsd(BigInt(l.data), info);
    }
    const walk = (f: CallFrame, reverted: boolean) => {
      const rev = reverted || !!f.error;
      const t = f.type.toUpperCase();
      const v = BigInt(f.value ?? "0x0");
      if (!rev && v > 0n && t !== "DELEGATECALL" && t !== "STATICCALL"
        && getAddress(f.from) === this.safe && f.to && getAddress(f.to) !== this.safe) {
        outflow += weiToMicroUsd(v, this.policy);
      }
      for (const c of f.calls ?? []) walk(c, rev);
    };
    walk(trace, false);

    const blockNumber = BigInt(log.blockNumber);
    const block = await this.real.getBlock({ blockNumber });
    this.entries.set(txHash, {
      safeTxHash: log.topics[1]!, txHash, blockNumber, timestamp: block.timestamp, success, outflowMicroUsd: outflow,
    });
  }
}
