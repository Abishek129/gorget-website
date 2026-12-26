// Gorget's owner-setting-free rules applied to one executed Safe transaction (Step 37). Pure functions, no network.
// Rule ids match the Gorget server (gorget-rs rules.rs); R14 is the tracker's copy of the planned rule.
import { getAddress, hexToBigInt, keccak256, type Address, type Hex } from "viem";
import { CONFIG_EVENTS, MAX_UINT160, PERMIT2, SEL, TOPIC, type ChainConfig } from "./config.ts";
import { addrAndWord, permit2Approve, selector, unpackMultiSend, type Call, type SafeTx } from "./decode.ts";

export type Log = { address: Address; topics: Hex[]; data: Hex; logIndex: number };
export type Flag = { rule: "R0" | "R2" | "R3" | "R4" | "R5" | "R10" | "R14"; what: string };
export type ApprovalGrant = { kind: "erc20" | "nft-one" | "nft-all" | "permit2"; token: Address; spender: Address; amount: bigint };

const topicAddr = (t: Hex | undefined) => (t ? getAddress(`0x${t.slice(26)}`) : null);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The calls the Safe makes: the tx itself, or the items of a batch sent to one of Safe's own batching contracts. */
export function callsOf(tx: SafeTx, chain: ChainConfig): { calls: Call[]; batch: boolean; undecodable: boolean } {
  const top: Call = { operation: tx.operation, to: tx.to, value: tx.value, data: tx.data };
  if (tx.operation === 1 && chain.batchingContracts.some((b) => same(b, tx.to)) && selector(tx.data) === SEL.multiSend) {
    try {
      return { calls: unpackMultiSend(tx.data), batch: true, undecodable: false };
    } catch {
      return { calls: [top], batch: true, undecodable: true };
    }
  }
  return { calls: [top], batch: false, undecodable: false };
}

/** Delegatecalls to anything other than Safe's own batching contracts (R2). Exported so the scanner knows when to read slot 0. */
export function unknownDelegatecalls(tx: SafeTx, chain: ChainConfig): Address[] {
  const { calls, batch, undecodable } = callsOf(tx, chain);
  if (undecodable) return [tx.to];
  const out: Address[] = [];
  if (tx.operation === 1 && !batch) out.push(tx.to);
  if (batch) for (const c of calls) if (c.operation === 1) out.push(c.to); // a delegatecall inside a batch is never Safe's own batching
  return out;
}

const isMigration = (a: string, chain: ChainConfig) => chain.migrationContracts.some((m) => same(m, a));

/** "official Safe upgrade" when the tx's only non-batching delegatecalls go to Safe's own migration contracts. */
export function labelOf(tx: SafeTx, chain: ChainConfig): string | undefined {
  const dc = unknownDelegatecalls(tx, chain);
  return dc.length && dc.every((a) => isMigration(a, chain)) ? "official Safe upgrade" : undefined;
}

/** Genuine Safe at the moment before a tx: proxy code (at block−1) on the verified list, and slot 0 (at block−1) an
 *  official singleton. No code at block−1 (Safe created in this block, or a contract that comes and goes) → not genuine. */
export function genuineSafeAt(code: Hex | null | undefined, slot0: Hex | null | undefined, chain: ChainConfig): boolean {
  if (!code || code === "0x" || !slot0) return false;
  const okCode = chain.proxyCodeHashes.includes(keccak256(code));
  const okSlot = chain.safeSingletons.some((s) => same(s, `0x${slot0.slice(-40)}`));
  return okCode && okSlot;
}

/** Step 38e: true when the token's own ERC-20 Approval logs in this tx (owner = the Safe, this spender) end at 0, i.e.
 *  the permission was reset or used up before the tx ended. Explicit evidence only: no log or unreadable → false. */
export function endsAtZero(g: ApprovalGrant, safe: Address, unitLogs: Log[]): boolean {
  if (g.kind !== "erc20") return false;
  const own = unitLogs.filter((l) => same(l.address, g.token) && l.topics[0] === TOPIC.Approval && l.topics.length === 3 &&
    same(topicAddr(l.topics[1]) ?? "", safe) && same(topicAddr(l.topics[2]) ?? "", g.spender));
  if (!own.length) return false;
  const last = own.reduce((a, b) => (b.logIndex > a.logIndex ? b : a));
  if (!/^0x[0-9a-fA-F]{64}$/.test(last.data)) return false;
  return hexToBigInt(last.data) === 0n;
}

/** Spending permissions the Safe grants in this tx and still holds at its end (Step 38e), from its own calls (a Safe
 *  can only approve by calling the token itself). */
export function approvalsOf(tx: SafeTx, chain: ChainConfig, unitLogs: Log[], safe: Address): ApprovalGrant[] {
  return grantsOf(tx, chain, unitLogs).filter((g) => !endsAtZero(g, safe, unitLogs));
}

function grantsOf(tx: SafeTx, chain: ChainConfig, unitLogs: Log[]): ApprovalGrant[] {
  const out: ApprovalGrant[] = [];
  for (const c of callsOf(tx, chain).calls) {
    if (c.operation !== 0) continue;
    const sel = selector(c.data);
    if (sel === SEL.approve || sel === SEL.increaseAllowance) {
      const p = addrAndWord(c.data);
      if (!p || p.n === 0n) continue; // revoking is fine
      // ERC-721 approve has the same selector; its Approval event has 4 topics (tokenId indexed).
      const nft = unitLogs.some((l) => same(l.address, c.to) && l.topics[0] === TOPIC.Approval && l.topics.length === 4);
      out.push({ kind: nft ? "nft-one" : "erc20", token: c.to, spender: p.a, amount: p.n });
    } else if (sel === SEL.setApprovalForAll) {
      const p = addrAndWord(c.data);
      if (p && p.n !== 0n) out.push({ kind: "nft-all", token: c.to, spender: p.a, amount: 1n });
    } else if (sel === SEL.permit2Approve && same(c.to, PERMIT2)) {
      const p = permit2Approve(c.data);
      if (p && p.amount > 0n) out.push({ kind: "permit2", token: p.token, spender: p.spender, amount: p.amount });
    }
  }
  return out;
}

/** "Unlimited" (R14): larger than all of the token that exists. Unreadable supply → unlimited (fail closed). */
export function isUnlimited(g: ApprovalGrant, totalSupply: bigint | null | undefined): boolean {
  if (g.kind === "nft-all") return true;
  if (g.kind === "nft-one") return false;
  if (g.kind === "permit2" && g.amount === MAX_UINT160) return true;
  if (g.amount >= 1n << 255n) return true;
  if (totalSupply === null || totalSupply === undefined) return true;
  return g.amount > totalSupply;
}

export type Facts = {
  safe: Address;
  tx: SafeTx;
  unitLogs: Log[]; // logs between this tx's SafeMultiSigTransaction and its ExecutionSuccess/Failure
  executed: boolean;
  slot0Before?: Hex; // read only when there is an unknown delegatecall
  slot0After?: Hex;
  totalSupply: Map<string, bigint | null>; // lower-case token → supply (null = unreadable)
};

export function classify(f: Facts, chain: ChainConfig): Flag[] {
  const flags: Flag[] = [];
  const t = f.tx;
  const Z = "0x0000000000000000000000000000000000000000";
  const set = [
    t.safeTxGas ? `safeTxGas ${t.safeTxGas}` : "", t.baseGas ? `baseGas ${t.baseGas}` : "", t.gasPrice ? `gasPrice ${t.gasPrice}` : "",
    !same(t.gasToken, Z) ? `gasToken ${t.gasToken}` : "", !same(t.refundReceiver, Z) ? `refundReceiver ${t.refundReceiver}` : "",
  ].filter(Boolean);
  if (set.length) flags.push({ rule: "R0", what: `non-zero gas/refund settings (${set.join(", ")})` });
  const dc = [...new Set(unknownDelegatecalls(t, chain))];
  const official = dc.filter((a) => isMigration(a, chain));
  const other = dc.filter((a) => !isMigration(a, chain));
  if (other.length) flags.push({ rule: "R2", what: `delegatecall to ${other.join(", ")}, not one of Safe's own batching contracts` });
  if (official.length) flags.push({ rule: "R2", what: `delegatecall to ${official.join(", ")}, Safe's official upgrade contract` });
  // Slot 0 empty before = no Safe at this address before the tx (created in it), not a changed slot 0. The scanner
  // already excludes such txs (no proxy code at block−1); this keeps classify() correct on its own.
  const before = f.slot0Before && BigInt(f.slot0Before === "0x" ? 0 : f.slot0Before) !== 0n ? f.slot0Before : undefined;
  if (before && f.slot0After && before.toLowerCase() !== f.slot0After.toLowerCase()) {
    flags.push({ rule: "R3", what: "slot 0 (the Safe's logic contract) changed" });
  }
  for (const l of f.unitLogs) {
    const ev = same(l.address, f.safe) ? CONFIG_EVENTS[l.topics[0] ?? ""] : undefined;
    if (ev && !flags.some((x) => x.what === ev.what)) flags.push({ rule: ev.rule, what: ev.what });
  }
  // Safe v1.1.1 / v1.2.0 change the fallback handler without an event (Step 38d): also read the Safe's own call to
  // setFallbackHandler from the decoded tx (direct or in a batch). On v1.3.0+ the event says the same; no double flag.
  const fbWhat = CONFIG_EVENTS[TOPIC.ChangedFallbackHandler]!.what;
  if (f.executed && !flags.some((x) => x.what === fbWhat) &&
      callsOf(t, chain).calls.some((c) => c.operation === 0 && same(c.to, f.safe) && selector(c.data) === SEL.setFallbackHandler)) {
    flags.push({ rule: "R5", what: fbWhat });
  }
  for (const g of approvalsOf(t, chain, f.unitLogs, f.safe)) {
    const unlimited = isUnlimited(g, f.totalSupply.get(g.token.toLowerCase()));
    const label = g.kind === "nft-all" ? "permission for all its NFTs" : g.kind === "nft-one" ? "permission for one NFT" : unlimited ? "unlimited spending permission" : "spending permission";
    flags.push({ rule: "R10", what: `${label} on ${g.token} to ${g.spender}${g.kind === "permit2" ? " (via Permit2)" : ""}` });
    if (unlimited) flags.push({ rule: "R14", what: `unlimited approval on ${g.token} to ${g.spender}` });
  }
  return flags;
}

// ---- Step 38f: executions by a Safe module ----
export const MODULE_LABEL = "via module (Guard bypassed)";

/** Approvals the Safe grants in a unit, read from logs (a module's call details are unknown on non-L2 Safes):
 *  ERC-20 Approval (owner = Safe) and ApprovalForAll(owner = Safe), keeping those still > 0 at the end. With `txLogs`
 *  (the whole receipt), "the end" is the end of the transaction: a later log in the same tx (for example another module
 *  call resetting it to 0) decides. */
export function logApprovals(safe: Address, unitLogs: Log[], txLogs?: Log[]): ApprovalGrant[] {
  const last = new Map<string, ApprovalGrant>();
  const unitMax = Math.max(-1, ...unitLogs.map((l) => l.logIndex));
  const later = (txLogs ?? []).filter((l) => l.logIndex > unitMax);
  const granted = new Set<string>();
  for (const l of [...unitLogs, ...later].sort((a, b) => a.logIndex - b.logIndex)) {
    const isAll = l.topics[0] === TOPIC.ApprovalForAll && l.topics.length === 3;
    const isErc20 = l.topics[0] === TOPIC.Approval && l.topics.length === 3;
    if (!(isAll || isErc20) || !same(topicAddr(l.topics[1]) ?? "", safe)) continue;
    const spender = topicAddr(l.topics[2])!;
    const n = /^0x[0-9a-fA-F]{64}$/.test(l.data) ? hexToBigInt(l.data) : null;
    // Unreadable amount → keep as a grant (fail closed): flagged as unlimited by isUnlimited (≥ 2^255).
    const amount = n ?? (1n << 255n);
    const k = `${l.address.toLowerCase()}|${spender.toLowerCase()}|${isAll}`;
    if (l.logIndex <= unitMax) granted.add(k); else if (!granted.has(k)) continue; // later logs only update this unit's grants
    last.set(k, { kind: isAll ? "nft-all" : "erc20", token: getAddress(l.address), spender, amount });
  }
  return [...last.values()].filter((g) => g.amount !== 0n);
}

export type ModuleFacts = {
  safe: Address; module: Address; call: { to: Address; value: bigint; data: Hex; operation: number } | null;
  unitLogs: Log[]; executed: boolean; slot0Before?: Hex; slot0After?: Hex; totalSupply: Map<string, bigint | null>;
  txLogs?: Log[]; // the whole receipt: approvals are judged at the end of the tx
  insideOwnerExec?: boolean; // the module ran inside an owner-signed execution of this Safe that was read: its logs are judged there
};

/** Rules for a module execution. From logs: R4/R5 (the Safe's config events), R10/R14 (approvals the Safe holds at the
 *  end). With L2 call details: R2 (delegatecall to anything but Safe's own batching) and R3 (slot 0 changed). */
export function classifyModule(f: ModuleFacts, chain: ChainConfig): Flag[] {
  const flags: Flag[] = [];
  if (f.call) { // R2 is about the module's own call, so it applies even inside an owner-signed execution
    const z = getAddress("0x0000000000000000000000000000000000000000");
    const asTx: SafeTx = { ...f.call, operation: f.call.operation as 0 | 1, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: z, refundReceiver: z };
    const dc = [...new Set(unknownDelegatecalls(asTx, chain))];
    if (dc.length) flags.push({ rule: "R2", what: `module ${f.module} delegatecalls ${dc.join(", ")}` });
  }
  if (f.insideOwnerExec) return flags; // slot 0, config events and approvals are already judged in the owner-signed incident
  // Slot 0 is compared whenever both readings exist (also without call details: non-L2 Safes).
  const before = f.slot0Before && BigInt(f.slot0Before === "0x" ? 0 : f.slot0Before) !== 0n ? f.slot0Before : undefined;
  if (before && f.slot0After && before.toLowerCase() !== f.slot0After.toLowerCase()) flags.push({ rule: "R3", what: "slot 0 (the Safe's logic contract) changed" });
  if (f.executed) {
    for (const l of f.unitLogs) {
      const ev = same(l.address, f.safe) ? CONFIG_EVENTS[l.topics[0] ?? ""] : undefined;
      if (ev && !flags.some((x) => x.what === ev.what)) flags.push({ rule: ev.rule, what: ev.what });
    }
    for (const g of logApprovals(f.safe, f.unitLogs, f.txLogs)) {
      const unlimited = isUnlimited(g, f.totalSupply.get(g.token.toLowerCase()));
      const label = g.kind === "nft-all" ? "permission for all its NFTs" : unlimited ? "unlimited spending permission" : "spending permission";
      flags.push({ rule: "R10", what: `${label} on ${g.token} to ${g.spender}` });
      if (unlimited) flags.push({ rule: "R14", what: `unlimited approval on ${g.token} to ${g.spender}` });
    }
  }
  return flags;
}

/** Value leaving the Safe in this tx: ETH from its own CALLs, ERC-20 from Transfer logs. Only for executed txs. */
export function outflowsOf(f: Pick<Facts, "safe" | "tx" | "unitLogs" | "executed">, chain: ChainConfig): { eth: bigint; tokens: Map<string, bigint>; ethUnknown: boolean } {
  const tokens = new Map<string, bigint>();
  if (!f.executed) return { eth: 0n, tokens, ethUnknown: false };
  let eth = 0n;
  const { calls } = callsOf(f.tx, chain);
  for (const c of calls) if (c.operation === 0 && !same(c.to, f.safe)) eth += c.value;
  // ETH moved by an unknown delegatecall isn't visible without tracing.
  const ethUnknown = unknownDelegatecalls(f.tx, chain).length > 0;
  for (const l of f.unitLogs) {
    if (l.topics[0] !== TOPIC.Transfer || l.topics.length !== 3 || l.data.length !== 66) continue; // ERC-20 only
    if (!same(topicAddr(l.topics[1]) ?? "", f.safe) || same(topicAddr(l.topics[2]) ?? "", f.safe)) continue;
    const k = l.address.toLowerCase();
    tokens.set(k, (tokens.get(k) ?? 0n) + hexToBigInt(l.data));
  }
  return { eth, tokens, ethUnknown };
}

/** Split a receipt's logs into the units of each Safe tx: from its SafeMultiSigTransaction log to the matching
 *  ExecutionSuccess/ExecutionFailure emitted by the same Safe. */
export function unitLogs(receiptLogs: Log[], safe: Address, eventLogIndex: number): { logs: Log[]; executed: boolean | null } {
  const sorted = [...receiptLogs].sort((a, b) => a.logIndex - b.logIndex);
  const out: Log[] = [];
  for (const l of sorted) {
    if (l.logIndex <= eventLogIndex) continue;
    if (same(l.address, safe) && (l.topics[0] === TOPIC.ExecutionSuccess || l.topics[0] === TOPIC.ExecutionFailure)) {
      return { logs: out, executed: l.topics[0] === TOPIC.ExecutionSuccess };
    }
    out.push(l);
  }
  return { logs: out, executed: null }; // no end marker found: unknown (reported, never guessed)
}
