// Step 38c: split Safe logs into one unit per Safe execution, and pick how each is read. Pure functions, no network.
//  - event route: the Safe emitted SafeMultiSigTransaction (L2 singletons) → details from the event (Step 37 code).
//  - input route: only ExecutionSuccess/ExecutionFailure (non-L2 singletons) → details from the tx input, if the tx is a
//    direct execTransaction call to that Safe and the Safe executed once in the tx.
//  - anything else is "unreadable" with a reason: counted, never guessed.
import { decodeAbiParameters, getAddress, type Address, type Hex } from "viem";
import { TOPIC } from "./config.ts";
import { decodeExecTransactionInput, decodeSafeTxEvent, selector, type SafeTx } from "./decode.ts";
import { SEL } from "./config.ts";
import type { Log } from "./rules.ts";

export type RawLog = { address: string; topics: Hex[]; data: Hex; logIndex: number | string; transactionHash: Hex; blockNumber: number | string; blockTimestamp?: string | number; removed?: boolean };
export type EventUnit = { source: "event"; safe: Address; txHash: Hex; block: number; ts: number; logIndex: number; tx: SafeTx };
export type InputCandidate = { source: "input"; safe: Address; txHash: Hex; block: number; ts: number; logIndex: number; execLogIndex: number; execsInTx: number };
export type UnreadableReason = "relayed" | "multiple-executions" | "decode-error" | "not-execTransaction";

const isExec = (t: Hex | undefined) => t === TOPIC.ExecutionSuccess || t === TOPIC.ExecutionFailure;
const num = (x: number | string) => Number(x);

/** One unit per Safe execution. Event-route units keep the SafeMultiSigTransaction log index (so Step 37 incident ids
 *  don't change); input candidates use the execution log index. An event that fails to decode isn't a genuine Safe
 *  event layout and is dropped (as in Step 37); its execution log is then not turned into an input candidate either. */
export function splitUnits(logs: RawLog[]): { events: EventUnit[]; inputs: InputCandidate[] } {
  const byTx = new Map<string, RawLog[]>();
  for (const l of logs) if (!l.removed) (byTx.get(l.transactionHash) ?? byTx.set(l.transactionHash, []).get(l.transactionHash)!).push(l);
  const events: EventUnit[] = [], inputs: InputCandidate[] = [];
  for (const [, tl] of byTx) {
    tl.sort((a, b) => num(a.logIndex) - num(b.logIndex));
    const pending = new Map<string, RawLog | "bad">(); // per Safe: an open SafeMultiSigTransaction waiting for its execution log
    const execCount = new Map<string, number>();
    for (const l of tl) if (isExec(l.topics[0])) execCount.set(l.address.toLowerCase(), (execCount.get(l.address.toLowerCase()) ?? 0) + 1);
    const meta = (l: RawLog) => ({ safe: getAddress(l.address), txHash: l.transactionHash, block: num(l.blockNumber), ts: Number(l.blockTimestamp ?? NaN) });
    const emitEvent = (ev: RawLog) => {
      try { events.push({ source: "event", ...meta(ev), logIndex: num(ev.logIndex), tx: decodeSafeTxEvent(ev.data) }); } catch { /* not a Safe event layout */ }
    };
    for (const l of tl) {
      const a = l.address.toLowerCase();
      if (l.topics[0] === TOPIC.SafeMultiSigTransaction) {
        const prev = pending.get(a);
        if (prev && prev !== "bad") emitEvent(prev); // an earlier event never got its execution log: still a unit (end unknown)
        let ok = true; try { decodeSafeTxEvent(l.data); } catch { ok = false; }
        pending.set(a, ok ? l : "bad");
      } else if (isExec(l.topics[0])) {
        const prev = pending.get(a);
        pending.delete(a);
        if (prev === "bad") continue; // belongs to a non-Safe event layout
        if (prev) { emitEvent(prev); continue; }
        inputs.push({ source: "input", ...meta(l), logIndex: num(l.logIndex), execLogIndex: num(l.logIndex), execsInTx: execCount.get(a) ?? 1 });
      }
    }
    for (const [, prev] of pending) if (prev !== "bad") emitEvent(prev);
  }
  return { events, inputs };
}

// ---- Step 38f: executions by a Safe module (execTransactionFromModule). They need no owner signatures and, in Safe
// v1.4.1, never pass the Guard. Every Safe logs ExecutionFromModuleSuccess/Failure(module) after the call; L2 Safes
// also log SafeModuleTransaction(module, to, value, data, operation) before it.
export type ModuleCall = { to: Address; value: bigint; data: Hex; operation: number };
export type ModuleUnit = {
  source: "module"; safe: Address; txHash: Hex; block: number; ts: number;
  logIndex: number; // the ExecutionFromModule* log
  startAfter: number; // the unit's logs are those with startAfter < logIndex < this.logIndex
  module: Address; executed: boolean; call: ModuleCall | null; // call: L2 only
};
const isModuleExec = (t: Hex | undefined) => t === TOPIC.ExecutionFromModuleSuccess || t === TOPIC.ExecutionFromModuleFailure;

export function decodeSafeModuleTransaction(data: Hex): { module: Address; call: ModuleCall } {
  const [module, to, value, d, operation] = decodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "uint8" }], data);
  if (operation !== 0 && operation !== 1) throw new Error("bad operation");
  return { module: getAddress(module), call: { to: getAddress(to), value, data: d, operation } };
}

/** One unit per module execution. Logs belong to the unit from its SafeModuleTransaction (L2) or else from the same
 *  Safe's previous execution-type log in the tx (or the tx start) up to its ExecutionFromModule* log. An L2 event whose
 *  module differs from the execution log's, or that doesn't decode, gives no call details (log rules still apply). */
export function splitModuleUnits(logs: RawLog[]): ModuleUnit[] {
  const byTx = new Map<string, RawLog[]>();
  for (const l of logs) if (!l.removed) (byTx.get(l.transactionHash) ?? byTx.set(l.transactionHash, []).get(l.transactionHash)!).push(l);
  const out: ModuleUnit[] = [];
  for (const [, tl] of byTx) {
    tl.sort((a, b) => num(a.logIndex) - num(b.logIndex));
    const lastBoundary = new Map<string, number>(); // per Safe: log index of its previous execution-type log
    const pending = new Map<string, RawLog>(); // per Safe: open SafeModuleTransaction
    for (const l of tl) {
      const a = l.address.toLowerCase(), t = l.topics[0];
      if (t === TOPIC.SafeModuleTransaction) { pending.set(a, l); continue; }
      if (isModuleExec(t)) {
        const ev = pending.get(a); pending.delete(a);
        const module = l.topics[1] ? getAddress(`0x${l.topics[1].slice(26)}`) : null;
        let call: ModuleCall | null = null;
        if (ev) { try { const d = decodeSafeModuleTransaction(ev.data); if (module && d.module === module) call = d.call; } catch { /* no details */ } }
        if (module) out.push({
          source: "module", safe: getAddress(l.address), txHash: l.transactionHash, block: num(l.blockNumber), ts: Number(l.blockTimestamp ?? NaN),
          logIndex: num(l.logIndex), startAfter: ev ? num(ev.logIndex) : lastBoundary.get(a) ?? -1, module,
          executed: t === TOPIC.ExecutionFromModuleSuccess, call,
        });
      }
      if (isModuleExec(t) || isExec(t)) lastBoundary.set(a, num(l.logIndex));
    }
  }
  return out;
}

/** The logs of a module unit. */
export function moduleUnitLogs(receiptLogs: Log[], u: Pick<ModuleUnit, "startAfter" | "logIndex">): Log[] {
  return receiptLogs.filter((l) => l.logIndex > u.startAfter && l.logIndex < u.logIndex).sort((a, b) => a.logIndex - b.logIndex);
}

/** The log range an owner-signed execution judges: event route from its SafeMultiSigTransaction to its execution log
 *  (open-ended if none), input route everything before its execution log. */
export type OwnerRange = { safe: Address; txHash: Hex; start: number; end: number };
export function ownerRange(u: { source: "event" | "input"; safe: Address; txHash: Hex; logIndex: number; execLogIndex?: number }, receiptLogs: Log[]): OwnerRange {
  if (u.source === "input") return { safe: u.safe, txHash: u.txHash, start: -1, end: u.execLogIndex! };
  const end = receiptLogs.filter((l) => l.logIndex > u.logIndex && l.address.toLowerCase() === u.safe.toLowerCase() && isExec(l.topics[0]))
    .sort((a, b) => a.logIndex - b.logIndex)[0]?.logIndex ?? Infinity;
  return { safe: u.safe, txHash: u.txHash, start: u.logIndex, end };
}

/** A module execution inside the range of a read owner-signed execution of the same Safe in the same tx. */
export function insideOwnerExec(m: Pick<ModuleUnit, "safe" | "txHash" | "logIndex">, ranges: OwnerRange[]): boolean {
  return ranges.some((r) => r.txHash === m.txHash && r.safe.toLowerCase() === m.safe.toLowerCase() && r.start < m.logIndex && m.logIndex < r.end);
}

/** Decide an input candidate from its transaction. */
export function readInput(c: InputCandidate, tx: { to: string | null; input: Hex } | null): { tx: SafeTx } | { unreadable: UnreadableReason } {
  if (!tx || !tx.to || tx.to.toLowerCase() !== c.safe.toLowerCase()) return { unreadable: "relayed" };
  if (selector(tx.input) !== SEL.execTransaction) return { unreadable: "not-execTransaction" };
  if (c.execsInTx !== 1) return { unreadable: "multiple-executions" };
  try { return { tx: decodeExecTransactionInput(tx.input) }; } catch { return { unreadable: "decode-error" }; }
}

/** The logs of an input-route unit: everything in the receipt before its execution log (the whole tx is this one Safe call). */
export function inputUnitLogs(receiptLogs: Log[], execLogIndex: number, execTopic: Hex | undefined): { logs: Log[]; executed: boolean | null } {
  const logs = receiptLogs.filter((l) => l.logIndex < execLogIndex).sort((a, b) => a.logIndex - b.logIndex);
  return { logs, executed: execTopic === TOPIC.ExecutionSuccess ? true : execTopic === TOPIC.ExecutionFailure ? false : null };
}
