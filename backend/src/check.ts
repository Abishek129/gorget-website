// The Gorget service: validate → real nonce → ledger sync → simulate → rules → approve (if allowed).
// Checks run one at a time, so the spending figures and the approver's own nonce never race.
// Any error inside the pipeline → BLOCK (fail closed). Invalid input → BadRequest (nothing written).
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { Approver, guardAbi } from "./approve.js";
import { assertChains, makeChains, rpc, type Chains } from "./chain.js";
import type { Config } from "./config.js";
import { Ledger } from "./ledger.js";
import { loadPolicy, type Policy } from "./policy.js";
import { fmtUsd, type Reason } from "./rules-core.js";
import { evaluate, type ConfigFlags } from "./rules.js";
import { readSafeConfig, safeTxHash, type SafeTx } from "./safe.js";
import { Simulator, type SimResult } from "./simulate.js";

// `cast keccak "RemovalScheduled(uint64)"`
const TOPIC_REMOVAL_SCHEDULED = "0x5662d3beac6b3937ba85cc2a584e95966ebcfd30c274539aaf621ead650bb524";

export class BadRequest extends Error {}

const addressAny = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte hex address").transform((a) => getAddress(a));
const uint = z.string().regex(/^\d{1,78}$/, "must be a non-negative integer string").transform((s) => BigInt(s))
  .refine((v) => v < 2n ** 256n, "must fit in uint256");
const hexBytes = z.string().regex(/^0x([0-9a-fA-F]{2})*$/, "must be 0x-prefixed hex bytes").max(2 + 2 * 128_000).transform((s) => s as Hex);

export const CheckRequest = z.object({
  safe: addressAny,
  tx: z.object({
    to: addressAny, value: uint, data: hexBytes, operation: z.number().int().min(0).max(255),
    safeTxGas: uint, baseGas: uint, gasPrice: uint, gasToken: addressAny, refundReceiver: addressAny,
    nonce: z.union([z.number().int().nonnegative().transform((n) => BigInt(n)), uint]),
  }).strict(),
}).strict();

export type BalanceChange = { token: string; address: Address; delta: string };
export type CheckResponse = {
  decision: "allow" | "block";
  reasons: Reason[];
  safeTxHash: Hex;
  approvalTx: Hex | null;
  expiresAt: number | null;
  simulation: {
    ok: boolean; error: string | null; reverted: boolean; revertReason: string | null;
    outflowUsd: string | null;
    balanceChanges: BalanceChange[];
    configChanges: ConfigFlags;
    storageChanges: { address: Address; slot: Hex; label: string | null; before: Hex; after: Hex }[];
    approvals: { token: Address; spender: Address; value: string }[];
    forkBlock: string | null;
  };
  latencyMs: { decode: number; simulate: number; rules: number; decision: number; approvalConfirmed: number | null; total: number; simulateSteps: Record<string, number> };
};

const ms = (a: number, b: number) => Math.round((b - a) * 10) / 10;

function balanceChanges(sim: SimResult, policy: Policy): BalanceChange[] {
  if (!sim.ok) return [];
  const m = new Map<string, bigint>();
  const add = (token: string, a: Address, d: bigint) => m.set(`${token}|${a}`, (m.get(`${token}|${a}`) ?? 0n) + d);
  for (const t of sim.tokenTransfers) {
    const sym = policy.tokens.get(t.token)?.symbol ?? t.token;
    add(sym, t.from, -t.value); add(sym, t.to, t.value);
  }
  // ethOut = moves from the Safe, ethIn = moves to the Safe; a Safe→Safe move is in both, count it once.
  for (const e of [...sim.ethOut, ...sim.ethIn.filter((x) => x.from !== x.to)]) {
    add("ETH", e.from, -e.value); add("ETH", e.to, e.value);
  }
  return [...m.entries()].filter(([, d]) => d !== 0n).map(([k, d]) => {
    const [token, address] = k.split("|") as [string, Address];
    return { token, address, delta: d.toString() };
  });
}

export class Gorget {
  readonly chains: Chains;
  readonly policy: Policy;
  readonly simulator: Simulator;
  readonly ledger: Ledger;
  readonly approver: Approver;
  private queue: Promise<unknown> = Promise.resolve();
  private watcher: NodeJS.Timeout | null = null;
  private watchFrom: bigint | null = null;
  removalAlerts: { readyAt: string; block: string; txHash: Hex }[] = [];

  constructor(readonly cfg: Config, policy?: Policy) {
    this.chains = makeChains(cfg.realRpcUrl, cfg.simRpcUrl);
    this.policy = policy ?? loadPolicy(cfg.policyFile);
    this.simulator = new Simulator({ chains: this.chains, guard: cfg.guard });
    this.ledger = new Ledger(this.chains.real, cfg.safe, this.policy, { startBlock: cfg.ledgerStartBlock });
    this.approver = new Approver(this.chains.real, cfg.realRpcUrl, cfg.approverKey, cfg.guard);
  }

  /** Refuse to start unless the chains, guard and approver key all match. */
  async init(opts: { watchIntervalMs?: number } = {}): Promise<void> {
    await assertChains(this.chains);
    const real = this.chains.real, g = this.cfg.guard;
    const [gSafe, gApprover, maxTtl] = await Promise.all([
      real.readContract({ address: g, abi: guardAbi, functionName: "safe" }),
      real.readContract({ address: g, abi: guardAbi, functionName: "approver" }),
      real.readContract({ address: g, abi: guardAbi, functionName: "maxTtl" }),
    ]);
    if (getAddress(gSafe) !== this.cfg.safe) throw new Error("guard protects a different Safe");
    if (getAddress(gApprover) !== this.approver.address) throw new Error("APPROVER_PRIVATE_KEY is not the guard's approver");
    if (BigInt(this.policy.approvalTtlSeconds) > maxTtl) throw new Error(`approvalTtlSeconds exceeds the guard's maxTtl (${maxTtl})`);
    await this.ledger.init();
    this.watchFrom = await real.getBlockNumber();
    const interval = opts.watchIntervalMs ?? 2_000;
    if (interval > 0) {
      this.watcher = setInterval(() => void this.watchRemovals(), interval);
      this.watcher.unref();
    }
  }

  close() { if (this.watcher) clearInterval(this.watcher); }

  /** A3.3: shout when someone schedules the guard's removal. */
  async watchRemovals(): Promise<void> {
    try {
      const latest = await this.chains.real.getBlockNumber();
      if (this.watchFrom === null || latest < this.watchFrom) return;
      const logs = await rpc<{ data: Hex; blockNumber: Hex; transactionHash: Hex }[]>(this.chains.real, "eth_getLogs", [{
        address: this.cfg.guard, fromBlock: `0x${this.watchFrom.toString(16)}`, toBlock: `0x${latest.toString(16)}`, topics: [TOPIC_REMOVAL_SCHEDULED],
      }]);
      for (const l of logs) {
        const a = { readyAt: BigInt(l.data).toString(), block: BigInt(l.blockNumber).toString(), txHash: l.transactionHash };
        this.removalAlerts.push(a);
        console.error(`\n🚨 GUARD REMOVAL SCHEDULED for Safe ${this.cfg.safe}: allowed from timestamp ${a.readyAt} (tx ${a.txHash}). If this wasn't you, the owners must cancelRemoval() now.\n`);
      }
      this.watchFrom = latest + 1n;
    } catch (e) {
      console.error(`removal watcher error: ${(e as Error).message}`);
    }
  }

  /** Queue a check (one at a time). Throws BadRequest for invalid input; otherwise always returns a decision. */
  check(body: unknown): Promise<CheckResponse> {
    const run = this.queue.then(() => this.runCheck(body)).catch((e) => {
      if (e instanceof BadRequest) this.writeLog({ time: new Date().toISOString(), decision: "invalid", error: e.message });
      throw e;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runCheck(body: unknown): Promise<CheckResponse> {
    const t0 = performance.now();
    const parsed = CheckRequest.safeParse(body);
    if (!parsed.success) throw new BadRequest(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    if (parsed.data.safe !== this.cfg.safe) throw new BadRequest(`this Gorget instance protects ${this.cfg.safe} only`);
    const tx: SafeTx = parsed.data.tx;
    let h: Hex;
    try { h = safeTxHash(this.cfg.safe, tx); } catch (e) { throw new BadRequest((e as Error).message); }
    const t1 = performance.now();

    const [realNonce, ledgerSummary] = await Promise.all([
      readSafeConfig(this.chains.real, this.cfg.safe).then((c) => c.nonce).catch(() => null),
      this.ledger.sync().then(() => this.ledger.summary()).catch((e) => { console.error(`ledger sync failed: ${(e as Error).message}`); return null; }),
    ]);
    const sim = await this.simulator.simulate(this.cfg.safe, tx);
    const t2 = performance.now();
    const d = evaluate({ safe: this.cfg.safe, guard: this.cfg.guard, tx, realNonce, sim, policy: this.policy, ledger: ledgerSummary });
    const t3 = performance.now();

    let decision = d.decision, approvalTx: Hex | null = null, expiresAt: number | null = null, approvalConfirmed: number | null = null;
    const reasons = [...d.reasons];
    if (decision === "allow") {
      try {
        const now = (await this.chains.real.getBlock({ blockTag: "latest" })).timestamp;
        const expiry = now + BigInt(this.policy.approvalTtlSeconds);
        const r = await this.approver.approve(h, expiry);
        approvalTx = r.txHash; expiresAt = Number(expiry); approvalConfirmed = r.confirmMs;
      } catch (e) {
        decision = "block";
        reasons.push({ rule: "APPROVAL", message: `could not write the approval on-chain: ${(e as Error).message.split("\n")[0]}` });
      }
    }
    const t4 = performance.now();

    const res: CheckResponse = {
      decision, reasons, safeTxHash: h, approvalTx, expiresAt,
      simulation: {
        ok: sim.ok, error: sim.ok ? null : sim.error,
        reverted: sim.ok ? !sim.executed : true, revertReason: sim.ok ? sim.revertReason : null,
        outflowUsd: d.outflowMicroUsd === null ? null : fmtUsd(d.outflowMicroUsd),
        balanceChanges: balanceChanges(sim, this.policy),
        configChanges: d.configChanges,
        storageChanges: sim.ok ? sim.storageChanges.map((c) => ({ address: c.address, slot: c.slot, label: c.label, before: c.before, after: c.after })) : [],
        approvals: sim.ok ? sim.approvals.map((a) => ({ token: a.token, spender: a.spender, value: a.kind === "approvalForAll" ? `all:${a.approved}` : a.value.toString(), kind: a.kind })) : [],
        forkBlock: sim.ok ? sim.forkBlock.toString() : null,
      },
      latencyMs: {
        decode: ms(t0, t1), simulate: ms(t1, t2), rules: ms(t2, t3), decision: ms(t0, t3),
        approvalConfirmed, total: ms(t0, t4), simulateSteps: sim.timingsMs,
      },
    };
    this.log(tx, res);
    return res;
  }

  private log(tx: SafeTx, res: CheckResponse) {
    try {
      mkdirSync(dirname(this.cfg.checkLog), { recursive: true });
      const line = JSON.stringify({
        time: new Date().toISOString(), safe: this.cfg.safe,
        tx: { ...tx, value: tx.value.toString(), safeTxGas: tx.safeTxGas.toString(), baseGas: tx.baseGas.toString(), gasPrice: tx.gasPrice.toString(), nonce: tx.nonce.toString() },
        decision: res.decision, reasons: res.reasons, safeTxHash: res.safeTxHash, approvalTx: res.approvalTx, latencyMs: res.latencyMs,
      });
      appendFileSync(this.cfg.checkLog, line + "\n");
    } catch (e) {
      console.error(`could not write check log: ${(e as Error).message}`);
    }
  }

  /** Rejected requests are logged with the error only, never the raw body. */
  private writeLog(entry: Record<string, unknown>) {
    try {
      mkdirSync(dirname(this.cfg.checkLog), { recursive: true });
      appendFileSync(this.cfg.checkLog, JSON.stringify(entry) + "\n");
    } catch (e) {
      console.error(`could not write check log: ${(e as Error).message}`);
    }
  }

  async health() {
    const real = this.chains.real;
    const out: Record<string, unknown> = { safe: this.cfg.safe, guard: this.cfg.guard, approver: this.approver.address };
    try {
      const [cfg, bal, readyAt, realBlock, simId] = await Promise.all([
        readSafeConfig(real, this.cfg.safe), real.getBalance({ address: this.approver.address }),
        real.readContract({ address: this.cfg.guard, abi: guardAbi, functionName: "removalReadyAt" }),
        real.getBlockNumber(), this.chains.sim.getChainId(),
      ]);
      Object.assign(out, {
        status: "ok", realChainBlock: realBlock.toString(), simChainReachable: simId === 84532,
        forkBlock: this.simulator.currentForkBlock.toString(),
        guardAttached: cfg.guard === this.cfg.guard, safeNonce: cfg.nonce.toString(),
        approverBalanceWei: bal.toString(),
        removalScheduled: readyAt === 0n ? null : { readyAt: readyAt.toString() },
        removalAlerts: this.removalAlerts,
        ledgerSyncedBlock: this.ledger.lastSyncedBlock?.toString() ?? null,
      });
    } catch (e) {
      Object.assign(out, { status: "degraded", error: (e as Error).message.split("\n")[0], note: "all transactions are blocked while degraded" });
    }
    return out;
  }

  async ledgerView() {
    await this.ledger.sync();
    const s = this.ledger.summary();
    return {
      spent24hUsd: fmtUsd(s.spent24hMicroUsd), dailyCapUsd: fmtUsd(this.policy.dailyCapMicroUsd),
      txCountLastHour: s.txCountLastHour, maxTxPerHour: this.policy.maxTxPerHour,
      executions: this.ledger.recent().map((e) => ({
        safeTxHash: e.safeTxHash, txHash: e.txHash, block: e.blockNumber.toString(), timestamp: Number(e.timestamp),
        success: e.success, outflowUsd: fmtUsd(e.outflowMicroUsd),
      })),
    };
  }
}

