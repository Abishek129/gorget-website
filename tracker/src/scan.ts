// Step 37: read-only tracker of real Safe activity on Base mainnet.
//   npx tsx src/scan.ts [--chain base] [--hours 24] [--from BLOCK --to BLOCK] [--max-windows N] [--out data]
// Each run continues from the saved checkpoint (first run: the last --hours). Progress is saved after every chunk,
// so an interrupted run resumes without losing or double-counting anything. No keys, no transactions.
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { decodeAbiParameters, getAddress, type Address, type Hex } from "viem";
import { CHAINS, SEL, TOPIC, type ChainConfig } from "./config.ts";
import { shortAddr, type SafeTx } from "./decode.ts";
import { insideOwnerExec, inputUnitLogs, moduleUnitLogs, ownerRange, readInput, splitModuleUnits, splitUnits, type EventUnit, type InputCandidate, type ModuleUnit } from "./units.ts";
import { headlineUsd, Prices, toUsd } from "./prices.ts";
import { Rpc } from "./rpc.ts";
import { approvalsOf, classify, classifyModule, genuineSafeAt, labelOf, logApprovals, MODULE_LABEL, outflowsOf, unitLogs, unknownDelegatecalls, type Flag, type Log } from "./rules.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const CHAIN: ChainConfig = CHAINS[arg("chain", "base")] ?? (() => { throw new Error("unknown chain"); })();
const HOURS = Number(arg("hours", "24"));
const MAX_WINDOWS = Number(arg("max-windows", "0")) || Infinity;
// Optional fixed block range (first run only; a saved checkpoint wins), e.g. to re-scan the same blocks as an earlier run.
const FROM_BLOCK = Number(arg("from", "0"));
const TO_BLOCK = Number(arg("to", "0"));
const OUT = arg("out", join(import.meta.dirname, "..", "data"));
const CONFIRMATIONS = CHAIN.confirmations; // stay behind the tip (per chain: Base 10 blocks, Ethereum 64)
const WINDOWS_PER_CHUNK = 30;
const PARALLEL = 3;
const TRACKED_TOKENS = 15; // most-moved priced tokens, used for "Safe holdings" in usd_at_risk
const MAX_USD_PER_TRANSFER = 500_000_000; // a single priced transfer above this is treated as a bad price and excluded
const KEEP_DAYS = 30;

type DayStats = {
  safeTxs: number; executedTxs: number; failedTxs: number; unknownEndTxs: number; usdScanned: number; flaggedTxs: number;
  usdAtRisk: number; byRule: Record<string, number>; unverifiedSafeTxs: number; ethMovedByUnknownCode: number; excludedPriceTransfers: number;
  officialUpgrades: number; // flagged txs that are Safe's own upgrade (label "official Safe upgrade")
  // Step 38c coverage: every execution of a genuine Safe, and how it was read (or why it couldn't be).
  allSafeExecutions: number; eventRouteTxs: number; inputRouteTxs: number; unreadableTxs: number; unreadableByReason: Record<string, number>;
  // Step 38f: executions by a Safe module (no owner signatures; never seen by a v1.4.1 Guard).
  moduleTxs: number; moduleUnverified: number; moduleNoDetails: number; moduleUsdMoved: number; moduleFlagged: number;
  moduleUsdAtRisk: number; moduleByRule: Record<string, number>; // Step 38f: kept apart from the owner-signed totals above
  moduleInsideOwnerTx: number; // module executions inside a read owner-signed execution of the same Safe (its logs are judged there)
  usdOtherTokens: number; otherTokenTransfers: number; // Step 45: value of non-major tokens above $1M per transfer, kept out of the totals
};
type Incident = {
  id: string; chain: string; txHash: Hex; explorer: string; block: number; time: string; safe: string;
  rules: string[]; details: string[]; usd_at_risk: number; usd_moved: number; executed: boolean | null;
  label?: string; // e.g. "official Safe upgrade" (Step 37b)
  source: "event" | "input" | "module"; // how the tx details were read (Step 38c); "module" = execTransactionFromModule (Step 38f)
  safeFull?: string; // Step 46: full address for Telegram alerts; live (private) files only, publish.ts drops it
};
type ChainStats = { lastBlock: number; days: Record<string, DayStats> };
type ChainState = { lastBlock: number; safes: Record<string, "safe" | "not-safe">; tokenVolumeUsd: Record<string, number> };
// Step 38f: a genuine Safe seen in a run that has modules enabled (or whose module list couldn't be read).
type ModuleEntry = { status: "ok" | "unknown"; modules: string[]; moreThan10: boolean; checkedAtBlock: number; checkedAt: string; moduleTxsSeen: string[] };

const readJson = <T>(f: string, def: T): T => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : def);
const writeJson = (f: string, v: unknown) => { writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 1) + "\n"); renameSync(`${f}.tmp`, f); };
const day = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const emptyDay = (): DayStats => ({ safeTxs: 0, executedTxs: 0, failedTxs: 0, unknownEndTxs: 0, usdScanned: 0, flaggedTxs: 0, usdAtRisk: 0, byRule: {}, unverifiedSafeTxs: 0, ethMovedByUnknownCode: 0, excludedPriceTransfers: 0, officialUpgrades: 0, allSafeExecutions: 0, eventRouteTxs: 0, inputRouteTxs: 0, unreadableTxs: 0, unreadableByReason: {}, moduleTxs: 0, moduleUnverified: 0, moduleNoDetails: 0, moduleUsdMoved: 0, moduleFlagged: 0, moduleUsdAtRisk: 0, moduleByRule: {}, moduleInsideOwnerTx: 0, usdOtherTokens: 0, otherTokenTransfers: 0 });
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const shortAll = (s: string) => s.replace(/0x[0-9a-fA-F]{40}/g, (a) => shortAddr(a));
const round2 = (n: number) => Math.round(n * 100) / 100;

async function pool<T, R>(items: T[], n: number, f: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await f(items[i]!); } }));
  return out;
}

type Unit = { source: "event" | "input"; safe: Address; tx: SafeTx; block: number; ts: number; txHash: Hex; logIndex: number; execLogIndex?: number };

async function main() {
  mkdirSync(OUT, { recursive: true });
  const fState = join(OUT, "state.json"), fInc = join(OUT, "incidents.json"), fStats = join(OUT, "stats.json");
  const allState = readJson<Record<string, ChainState>>(fState, {});
  const st: ChainState = allState[CHAIN.key] ?? { lastBlock: 0, safes: {}, tokenVolumeUsd: {} };
  const incidents = readJson<Incident[]>(fInc, []);
  const stats = readJson<{ chains: Record<string, ChainStats> }>(fStats, { chains: {} });
  const cs = (stats.chains[CHAIN.key] ??= { lastBlock: 0, days: {} });
  const days = cs.days;

  const rpc = new Rpc(CHAIN);
  const chainId = Number(await rpc.one<Hex>("eth_chainId", []));
  if (chainId !== CHAIN.chainId) throw new Error(`RPC is chain ${chainId}, expected ${CHAIN.chainId}`);
  const tip = Number(await rpc.one<Hex>("eth_blockNumber", [])) - CONFIRMATIONS;
  const head = TO_BLOCK ? Math.min(TO_BLOCK, tip) : tip;
  // The checkpoint lives in stats.json, next to the counts, so counts and checkpoint are always saved together.
  let from = cs.lastBlock ? cs.lastBlock + 1 : FROM_BLOCK || head - Math.round((HOURS * 3600) / CHAIN.blockTimeSec);
  const prices = new Prices(CHAIN);
  const started = Date.now();
  let windowsDone = 0;
  console.log(`${CHAIN.name}: blocks ${from} → ${head} (${head - from + 1} blocks, ${Math.ceil((head - from + 1) / CHAIN.logRange)} windows)`);

  // Log reads are the slow part (one paced endpoint), so the next chunk's logs are fetched while this chunk is processed.
  const fetchChunk = (start: number, done: number) => {
    const wins: [number, number][] = [];
    for (let b = start; b <= head && wins.length < WINDOWS_PER_CHUNK && done + wins.length < MAX_WINDOWS; b += CHAIN.logRange) wins.push([b, Math.min(b + CHAIN.logRange - 1, head)]);
    if (!wins.length) return null;
    const logs = pool(wins, PARALLEL, ([a, b]) => rpc.one<any[]>("eth_getLogs", [{ fromBlock: hex(a), toBlock: hex(b), topics: [[TOPIC.SafeMultiSigTransaction, TOPIC.ExecutionSuccess, TOPIC.ExecutionFailure, TOPIC.SafeModuleTransaction, TOPIC.ExecutionFromModuleSuccess, TOPIC.ExecutionFromModuleFailure]] }])).then((x) => x.flat());
    logs.catch(() => {}); // awaited below; avoids an unhandled-rejection crash while the previous chunk is still running
    return { wins, chunkEnd: wins[wins.length - 1]![1], logs };
  };
  let nextChunk = from <= head ? fetchChunk(from, 0) : null;
  const seenSafes = new Set<Address>(); // Step 38f: genuine Safes seen in this run (for the module list)
  const moduleTxsBySafe = new Map<Address, Hex[]>();
  const codeNow = new Map<string, Hex | null>(); // lower-case address → code at latest (Step 38d; only used from codeFixedFromBlock on)

  while (nextChunk) {
    // 1. Safe transaction events in the next chunk of windows.
    const { wins, chunkEnd } = nextChunk;
    const logs = await nextChunk.logs;
    nextChunk = chunkEnd < head && windowsDone + wins.length < MAX_WINDOWS ? fetchChunk(chunkEnd + 1, windowsDone + wins.length) : null;
    for (const l of logs) if (!l.removed && !Number.isFinite(Number(l.blockTimestamp ?? NaN))) throw new Error("log without blockTimestamp (this RPC needs a block-time lookup)");
    // One unit per Safe execution (Step 38c): event route (SafeMultiSigTransaction) or input candidate (execution log only).
    const split = splitUnits(logs);
    const units: (EventUnit | InputCandidate)[] = [...split.events, ...split.inputs];
    const mods: ModuleUnit[] = splitModuleUnits(logs); // Step 38f: executions by a Safe module

    // 2. Genuine Safes only, checked for every tx at the block before it (Step 37b): proxy code on the verified list
    //    and slot 0 an official Safe singleton. The verdict is never cached per address: a contract can be created and
    //    removed within one tx (seen on Base), so "genuine once" doesn't mean "genuine at this block".
    //    Step 38d: from Cancun on (EIP-6780) code can't change once a contract exists, so code at block−1 is either
    //    "none yet" or today's code. Code is read once per address per run (latest); "none yet" is still caught by
    //    slot 0 at block−1, which is read per (Safe, block) as before. Older blocks keep the per-block code read.
    const key = (u: { safe: Address; block: number }) => `${u.safe}@${u.block}`;
    const toCheck = [...new Map([...units, ...mods].map((u) => [key(u), u])).values()];
    const fixed = (u: { block: number }) => u.block - 1 >= CHAIN.codeFixedFromBlock;
    const needCode = [...new Set(toCheck.filter(fixed).map((u) => u.safe.toLowerCase()))].filter((a) => !codeNow.has(a));
    // Single requests: a free endpoint limits eth_getCode more tightly than other reads (flashbots, 13 Dec 2026).
    (await pool(needCode, PARALLEL, (a) => rpc.one<Hex>("eth_getCode", [a, "latest"]))).forEach((c, i) => codeNow.set(needCode[i]!, c));
    const fixedUnits = toCheck.filter(fixed), oldUnits = toCheck.filter((u) => !fixed(u));
    const prevSlot0 = (await pool(chunkOf(fixedUnits, 10), PARALLEL, (us) => rpc.batch<Hex>(us.map((u) => ({ method: "eth_getStorageAt", params: [u.safe, "0x0", hex(u.block - 1)] }))))).flat();
    const oldChecks = await pool(oldUnits, PARALLEL, (u) => rpc.batch<Hex>([
      { method: "eth_getCode", params: [u.safe, hex(u.block - 1)] },
      { method: "eth_getStorageAt", params: [u.safe, "0x0", hex(u.block - 1)] },
    ]));
    const genuine = new Map<string, boolean>();
    fixedUnits.forEach((u, i) => genuine.set(key(u), genuineSafeAt(codeNow.get(u.safe.toLowerCase()), prevSlot0[i], CHAIN)));
    oldUnits.forEach((u, i) => genuine.set(key(u), genuineSafeAt(oldChecks[i]![0], oldChecks[i]![1], CHAIN)));
    for (const u of units) {
      const d = (days[day(u.ts)] ??= emptyDay());
      if (genuine.get(key(u))) { st.safes[u.safe] = "safe"; d.allSafeExecutions++; } // st.safes: record only, never used to decide
      else { st.safes[u.safe] ??= "not-safe"; d.unverifiedSafeTxs++; }
    }
    const realMods = mods.filter((u) => genuine.get(key(u)));
    for (const u of mods) {
      const d = (days[day(u.ts)] ??= emptyDay());
      if (genuine.get(key(u))) { d.moduleTxs++; if (!u.call) d.moduleNoDetails++; seenSafes.add(u.safe); moduleTxsBySafe.set(u.safe, [...(moduleTxsBySafe.get(u.safe) ?? []), u.txHash]); }
      else d.moduleUnverified++;
    }
    for (const u of units) if (genuine.get(key(u))) seenSafes.add(u.safe);

    // 3. Input candidates: fetch the tx and decode a direct execTransaction call; anything else is unreadable (counted).
    const cands = split.inputs.filter((u) => genuine.get(key(u)));
    const candHashes = [...new Set(cands.map((u) => u.txHash))];
    const txs = new Map<string, any>();
    (await pool(chunkOf(candHashes, 10), PARALLEL, (hs) => rpc.batch<any>(hs.map((h) => ({ method: "eth_getTransactionByHash", params: [h] }))))).flat()
      .forEach((t, i) => { if (!t) throw new Error(`no transaction for ${candHashes[i]}`); txs.set(candHashes[i]!, t); });
    const real: Unit[] = split.events.filter((u) => genuine.get(key(u))).map((u) => ({ ...u }));
    for (const c of cands) {
      const r = readInput(c, txs.get(c.txHash));
      const d = days[day(c.ts)]!;
      if ("tx" in r) real.push({ ...c, tx: r.tx });
      else { d.unreadableTxs++; d.unreadableByReason[r.unreadable] = (d.unreadableByReason[r.unreadable] ?? 0) + 1; }
    }

    // 4. Receipts (logs of each Safe tx), slot 0 before/after for unknown delegatecalls, token supplies for approvals.
    const hashes = [...new Set([...real.map((u) => u.txHash), ...realMods.map((u) => u.txHash)])];
    const receipts = new Map<string, any>();
    (await pool(chunkOf(hashes, 10), PARALLEL, (hs) => rpc.batch<any>(hs.map((h) => ({ method: "eth_getTransactionReceipt", params: [h] }))))).flat()
      .forEach((r, i) => { if (!r) throw new Error(`no receipt for ${hashes[i]}`); receipts.set(r.transactionHash, r); });
    const facts = real.map((u) => {
      const r = receipts.get(u.txHash)!;
      const rl: Log[] = r.logs.map((l: any) => ({ address: getAddress(l.address), topics: l.topics, data: l.data, logIndex: Number(l.logIndex) }));
      const { logs: ul, executed } = u.source === "event" ? unitLogs(rl, u.safe, u.logIndex)
        : inputUnitLogs(rl, u.execLogIndex!, rl.find((l) => l.logIndex === u.execLogIndex)?.topics[0]);
      return { u, unitLogs: ul, executed, range: ownerRange(u, rl) };
    });
    const needSlot0 = facts.filter((f) => unknownDelegatecalls(f.u.tx, CHAIN).length > 0);
    const slot0s = await pool(needSlot0, PARALLEL, (f) => rpc.batch<Hex>([
      { method: "eth_getStorageAt", params: [f.u.safe, "0x0", hex(f.u.block - 1)] },
      { method: "eth_getStorageAt", params: [f.u.safe, "0x0", hex(f.u.block)] },
    ]));
    const slot0By = new Map(needSlot0.map((f, i) => [f, slot0s[i]!]));
    // Step 38f: module units. Logs from receipts; slot 0 before/after only when an L2 call delegatecalls outside Safe batching.
    const Z = getAddress("0x0000000000000000000000000000000000000000");
    const asTx = (u: ModuleUnit): SafeTx => ({ to: u.call?.to ?? Z, value: u.call?.value ?? 0n, data: u.call?.data ?? "0x", operation: (u.call?.operation ?? 0) as 0 | 1, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: Z, refundReceiver: Z });
    const modFacts = realMods.map((u) => {
      const r = receipts.get(u.txHash)!;
      const rl: Log[] = r.logs.map((l: any) => ({ address: getAddress(l.address), topics: l.topics, data: l.data, logIndex: Number(l.logIndex) }));
      const inside = insideOwnerExec(u, facts.map((o) => o.range));
      return { u, unitLogs: moduleUnitLogs(rl, u), rl, inside };
    });
    // Slot 0 is read when the module delegatecalls an unknown contract, or when the call is unknown (non-L2 Safe).
    const modNeedSlot0 = modFacts.filter((f) => !f.inside && (!f.u.call || unknownDelegatecalls(asTx(f.u), CHAIN).length > 0));
    const modSlot0s = await pool(modNeedSlot0, PARALLEL, (f) => rpc.batch<Hex>([
      { method: "eth_getStorageAt", params: [f.u.safe, "0x0", hex(f.u.block - 1)] },
      { method: "eth_getStorageAt", params: [f.u.safe, "0x0", hex(f.u.block)] },
    ]));
    const modSlot0By = new Map(modNeedSlot0.map((f, i) => [f, modSlot0s[i]!]));
    const supplyTokens = [...new Set([
      ...facts.flatMap((f) => approvalsOf(f.u.tx, CHAIN, f.unitLogs, f.u.safe).filter((g) => g.kind === "erc20" || g.kind === "permit2").map((g) => g.token.toLowerCase())),
      ...modFacts.filter((f) => !f.inside).flatMap((f) => logApprovals(f.u.safe, f.unitLogs, f.rl).filter((g) => g.kind === "erc20").map((g) => g.token.toLowerCase())),
    ])];
    const supplies = await rpc.batch<Hex>(supplyTokens.map((t) => ({ method: "eth_call", params: [{ to: t, data: SEL.totalSupply }, "latest"] })), () => true);
    const totalSupply = new Map(supplyTokens.map((t, i) => [t, supplies[i] && supplies[i] !== "0x" ? BigInt(supplies[i]!) : null]));

    // 4. Rules + money moved. Normal executions (event / input route) and module executions (Step 38f) end up in one
    //    list with the same shape, so "at risk" and incidents are handled the same way.
    type Ev = { safe: Address; block: number; ts: number; txHash: Hex; logIndex: number; executed: boolean | null; flags: Flag[]; usdMoved: number;
      flowTokens: string[]; approvalTokens: string[]; label?: string; source: Incident["source"] };
    const flows = facts.map((f) => outflowsOf({ safe: f.u.safe, tx: f.u.tx, unitLogs: f.unitLogs, executed: f.executed === true }, CHAIN));
    const modFlows = modFacts.map((f) => outflowsOf({ safe: f.u.safe, tx: asTx(f.u), unitLogs: f.unitLogs, executed: f.u.executed }, CHAIN));
    await prices.load([...flows, ...modFlows].flatMap((x) => [...x.tokens.keys()]).concat(Object.keys(st.tokenVolumeUsd)).concat(supplyTokens));
    // track = false for module executions: they don't change which tokens are "tracked" for owner-signed at-risk figures.
    const moved = (d: DayStats, fl: { eth: bigint; tokens: Map<string, bigint> }, track = true) => {
      let usd = toUsd(fl.eth, prices.eth());
      for (const [t, amt] of fl.tokens) {
        const v = toUsd(amt, prices.token(t));
        if (v > MAX_USD_PER_TRANSFER) { d.excludedPriceTransfers++; continue; }
        const h = headlineUsd(t, v, CHAIN); // Step 45: non-major tokens count at most $1M per transfer
        usd += h.counted;
        if (h.other > 0) { d.usdOtherTokens = (d.usdOtherTokens ?? 0) + h.other; d.otherTokenTransfers = (d.otherTokenTransfers ?? 0) + 1; }
        if (h.counted > 0 && track) st.tokenVolumeUsd[t] = (st.tokenVolumeUsd[t] ?? 0) + h.counted;
      }
      return usd;
    };
    const evs: Ev[] = facts.map((f, i) => {
      const s = slot0By.get(f);
      const flags = classify({ safe: f.u.safe, tx: f.u.tx, unitLogs: f.unitLogs, executed: f.executed === true, slot0Before: s?.[0] ?? undefined, slot0After: s?.[1] ?? undefined, totalSupply }, CHAIN);
      const d = (days[day(f.u.ts)] ??= emptyDay());
      d.safeTxs++;
      if (f.u.source === "event") d.eventRouteTxs++; else d.inputRouteTxs++;
      if (f.executed === true) d.executedTxs++; else if (f.executed === false) d.failedTxs++; else d.unknownEndTxs++;
      const usdMoved = moved(d, flows[i]!);
      if (flows[i]!.ethUnknown) d.ethMovedByUnknownCode++;
      d.usdScanned += usdMoved;
      const label = labelOf(f.u.tx, CHAIN);
      return { safe: f.u.safe, block: f.u.block, ts: f.u.ts, txHash: f.u.txHash, logIndex: f.u.logIndex, executed: f.executed, flags, usdMoved,
        flowTokens: [...flows[i]!.tokens.keys()],
        approvalTokens: approvalsOf(f.u.tx, CHAIN, f.unitLogs, f.u.safe).filter((g) => g.kind === "erc20" || g.kind === "permit2").map((g) => g.token.toLowerCase()),
        ...(label ? { label } : {}), source: f.u.source };
    });
    modFacts.forEach((f, i) => {
      const s = modSlot0By.get(f);
      const flags = classifyModule({ safe: f.u.safe, module: f.u.module, call: f.u.call, unitLogs: f.unitLogs, executed: f.u.executed, slot0Before: s?.[0] ?? undefined, slot0After: s?.[1] ?? undefined, totalSupply, txLogs: f.rl, insideOwnerExec: f.inside }, CHAIN);
      const d = (days[day(f.u.ts)] ??= emptyDay());
      if (f.inside) d.moduleInsideOwnerTx = (d.moduleInsideOwnerTx ?? 0) + 1;
      const usdMoved = moved(d, modFlows[i]!, false);
      d.moduleUsdMoved += usdMoved; // not added to usdScanned (owner-signed only)
      if (flags.length) d.moduleFlagged++;
      evs.push({ safe: f.u.safe, block: f.u.block, ts: f.u.ts, txHash: f.u.txHash, logIndex: f.u.logIndex, executed: f.u.executed, flags, usdMoved,
        flowTokens: [...modFlows[i]!.tokens.keys()],
        approvalTokens: logApprovals(f.u.safe, f.unitLogs, f.rl).filter((g) => g.kind === "erc20").map((g) => g.token.toLowerCase()),
        label: MODULE_LABEL, source: "module" });
    });

    // 5. usd_at_risk for flagged txs: Safe-wide rules → the Safe's ETH + tracked-token holdings at that block;
    //    approvals only → the Safe's balance of the approved tokens.
    const tracked = Object.entries(st.tokenVolumeUsd).sort((a, b) => b[1] - a[1]).slice(0, TRACKED_TOKENS).map(([t]) => t);
    const flagged = evs.filter((e) => e.flags.length);
    const risks = await pool(flagged, PARALLEL, async (e) => {
      const wide = e.flags.some((x) => !["R10", "R14"].includes(x.rule));
      const tokens = wide ? [...new Set([...tracked, ...e.flowTokens])] : [...new Set(e.approvalTokens)];
      await prices.load(tokens);
      const priced = tokens.filter((t) => prices.token(t));
      const reqs = [
        ...(wide ? [{ method: "eth_getBalance", params: [e.safe, hex(e.block)] }] : []),
        ...priced.map((t) => ({ method: "eth_call", params: [{ to: t, data: `${SEL.balanceOf}${e.safe.slice(2).toLowerCase().padStart(64, "0")}` }, hex(e.block)] })),
      ];
      const res = await rpc.batch<Hex>(reqs, () => true);
      let usd = wide && res[0] ? toUsd(BigInt(res[0]), prices.eth()) : 0;
      priced.forEach((t, j) => { const r = res[(wide ? 1 : 0) + j]; if (r && r !== "0x") { const v = toUsd(BigInt(r), prices.token(t)); if (v <= MAX_USD_PER_TRANSFER) usd += headlineUsd(t, v, CHAIN).counted; } });
      return usd;
    });
    flagged.forEach((e, i) => {
      const d = days[day(e.ts)]!;
      const rules = [...new Set(e.flags.map((x: Flag) => x.rule))].sort();
      if (e.source === "module") { // moduleFlagged was counted above
        d.moduleUsdAtRisk = (d.moduleUsdAtRisk ?? 0) + risks[i]!;
        d.moduleByRule ??= {};
        for (const r of rules) d.moduleByRule[r] = (d.moduleByRule[r] ?? 0) + 1;
      } else {
        d.flaggedTxs++;
        d.usdAtRisk += risks[i]!;
        for (const r of rules) d.byRule[r] = (d.byRule[r] ?? 0) + 1;
      }
      incidents.push({
        id: `${CHAIN.key}:${e.txHash}:${e.logIndex}`, chain: CHAIN.key, txHash: e.txHash, explorer: `${CHAIN.explorer}/tx/${e.txHash}`,
        block: e.block, time: new Date(e.ts * 1000).toISOString(), safe: shortAddr(e.safe), safeFull: e.safe, rules,
        details: e.flags.map((x: Flag) => `${x.rule}: ${shortAll(x.what)}`), usd_at_risk: round2(risks[i]!), usd_moved: round2(e.usdMoved), executed: e.executed, source: e.source,
        ...(e.label ? { label: e.label } : {}),
      });
      if (e.label === "official Safe upgrade") d.officialUpgrades++;
    });
    // 6. Save everything for this chunk, then move on.
    st.lastBlock = chunkEnd;
    cs.lastBlock = chunkEnd;
    windowsDone += wins.length;
    from = chunkEnd + 1;
    const cutoff = day(Date.now() / 1000 - KEEP_DAYS * 86400);
    for (const k of Object.keys(days)) if (k < cutoff) delete days[k];
    const kept = incidents.filter((x) => x.time.slice(0, 10) >= cutoff);
    const seen = new Set<string>();
    const dedup = kept.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
    incidents.length = 0; incidents.push(...dedup);
    allState[CHAIN.key] = st;
    writeJson(fInc, incidents);
    writeJson(fStats, { ...summary(stats.chains), generatedAt: new Date().toISOString(), chains: stats.chains, notes: NOTES });
    writeJson(fState, allState);
    const nGenuine = units.filter((u) => genuine.get(key(u))).length;
    const nInput = real.filter((u) => u.source === "input").length;
    const nMods = mods.length, nModsGenuine = realMods.length, nModsFlagged = evs.filter((e) => e.source === "module" && e.flags.length).length;
    console.log(`  up to block ${chunkEnd}: ${units.length} Safe executions (${nGenuine} genuine), ${real.length} read (${real.length - nInput} event, ${nInput} input), ${nGenuine - real.length} unreadable, ${flagged.length - nModsFlagged} flagged; modules: ${nMods} executions (${nModsGenuine} genuine), ${nModsFlagged} flagged · RPC calls ${rpc.calls}, retries ${rpc.retries} · ${Math.round((Date.now() - started) / 1000)} s`);
  }
  // Step 38f: which Safes seen in this run have modules enabled, read with getModulesPaginated(SENTINEL, 10) at the
  // checkpoint block. Listed only when there are modules or the read failed ("unknown", never "none"); a Safe that
  // now has none is removed from the list.
  if (seenSafes.size) {
    const fMods = join(OUT, "modules.json");
    const allMods = readJson<Record<string, Record<string, ModuleEntry>>>(fMods, {});
    const cm = (allMods[CHAIN.key] ??= {});
    const list = [...seenSafes];
    const call = `${SEL.getModulesPaginated}${"0".repeat(63)}1${(10).toString(16).padStart(64, "0")}`;
    const res = (await pool(chunkOf(list, 10), PARALLEL, (ss) => rpc.batch<Hex>(ss.map((a) => ({ method: "eth_call", params: [{ to: a, data: call }, hex(st.lastBlock)] })), () => true))).flat();
    let withModules = 0, unknown = 0;
    list.forEach((a, i) => {
      const base = { checkedAtBlock: st.lastBlock, checkedAt: new Date().toISOString(), moduleTxsSeen: [...new Set([...(cm[a]?.moduleTxsSeen ?? []), ...(moduleTxsBySafe.get(a) ?? [])])].slice(-10) };
      try {
        const [arr, next] = decodeAbiParameters([{ type: "address[]" }, { type: "address" }], res[i]!);
        if (!arr.length) { delete cm[a]; return; }
        cm[a] = { status: "ok", modules: arr.map((m) => getAddress(m)), moreThan10: BigInt(next) > 1n, ...base };
        withModules++;
      } catch {
        cm[a] = { status: "unknown", modules: [], moreThan10: false, ...base };
        unknown++;
      }
    });
    writeJson(fMods, allMods);
    console.log(`modules: ${list.length} genuine Safes checked at block ${st.lastBlock}: ${withModules} with modules enabled, ${unknown} unreadable`);
  }
  console.log(`done. ${CHAIN.name} checkpoint at block ${st.lastBlock}`);
  if (rpc.retries) console.log("retry reasons:", Object.fromEntries(rpc.retryReasons));
}

const NOTES = [
  "Read-only scan of executed Safe transactions (SafeMultiSigTransaction events) on public chains. Only genuine Safe proxies are counted: proxy code on the list of official Safe proxies, and slot 0 (an official Safe singleton) read at the block before each transaction (a Safe created in the same block is not counted). Since Cancun a contract's code can't change once it exists, so code is read once per Safe.",
  "Coverage: every execution of a genuine Safe is counted (allSafeExecutions). Details are read from the SafeMultiSigTransaction event (L2 Safes, source \"event\") or from the input of a direct execTransaction call (source \"input\"). Executions called through another contract, or several by one Safe in one tx, are counted as unreadable (unreadableByReason) and not scanned; coverage = safeTxs / allSafeExecutions.",
  "Incidents labelled \"official Safe upgrade\" are delegatecalls to Safe's own migration contracts. They are flagged because Gorget requires approval for any upgrade, not because they are attacks.",
  "Rules are Gorget's owner-setting-free rules: R0 gas-refund fields, R2 delegatecall to a non-Safe contract, R3 slot 0 changed, R4 owners/threshold changed, R5 module/guard/fallback handler changed, R10 token approval granted, R14 unlimited approval.",
  "usdScanned: ETH and ERC-20 value leaving each Safe, at current prices (DeFiLlama); unpriced tokens count as $0.",
  "Liquid tokens only in the totals: ETH and a short list of major tokens per chain (stablecoins, liquid-staked/wrapped ETH, wrapped BTC, and lending/savings receipts of these) count in full. Any other token counts at most $1M per transfer (or per balance in usd_at_risk), because a listed price for a thinly traded token can't be sold at; the value above that is reported apart as usdOtherTokens (otherTokenTransfers transfers).",
  "usd_at_risk: for approvals, the Safe's balance of the approved token; for other rules, the Safe's ETH plus its balance of the most-moved tracked tokens, at that block, at current prices (a lower bound).",
  "Module executions (source \"module\", label \"via module (Guard bypassed)\"): a Safe module ran a transaction with no owner signatures (execTransactionFromModule); Safe Guards don't see these. Counted from ExecutionFromModuleSuccess/Failure logs of genuine Safes. L2 Safes log the call (SafeModuleTransaction), so R2/R3 use it; other Safes give no call details (moduleNoDetails) and are judged from their logs: R3 (slot 0 read before/after), R4/R5 (the Safe's own config events), R10/R14 (the Safe's Approval logs, as they stand at the end of the transaction). A module execution that runs inside an owner-signed execution of the same Safe which was read (moduleInsideOwnerTx) keeps only R2: its logs are already judged in that owner-signed incident. Their totals (moduleTxs, moduleUsdMoved, moduleFlagged, moduleUsdAtRisk, moduleByRule) are kept apart from the owner-signed totals.",
  "modules.json: genuine Safes seen in a run that have modules enabled, read with getModulesPaginated at the checkpoint block (first 10; moreThan10 if there are more). A Safe whose list could not be read is listed as \"unknown\", never as having none.",
];

function chunkOf<T>(a: T[], n: number): T[][] { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; }

function summary(chains: Record<string, ChainStats>) {
  const since = day(Date.now() / 1000 - 7 * 86400);
  const t = { safeTxs: 0, usdScanned: 0, flaggedTxs: 0, usdAtRisk: 0, byRule: {} as Record<string, number>, allSafeExecutions: 0, unreadableTxs: 0, usdOtherTokens: 0, otherTokenTransfers: 0 };
  const m = { moduleTxs: 0, moduleUsdMoved: 0, moduleFlagged: 0, moduleUsdAtRisk: 0, moduleByRule: {} as Record<string, number> };
  for (const c of Object.values(chains)) for (const [k, d] of Object.entries(c.days)) {
    if (k < since) continue;
    t.safeTxs += d.safeTxs; t.usdScanned += d.usdScanned; t.flaggedTxs += d.flaggedTxs; t.usdAtRisk += d.usdAtRisk;
    t.allSafeExecutions += d.allSafeExecutions ?? 0; t.unreadableTxs += d.unreadableTxs ?? 0;
    t.usdOtherTokens += d.usdOtherTokens ?? 0; t.otherTokenTransfers += d.otherTokenTransfers ?? 0;
    for (const [r, n] of Object.entries(d.byRule)) t.byRule[r] = (t.byRule[r] ?? 0) + n;
    m.moduleTxs += d.moduleTxs ?? 0; m.moduleUsdMoved += d.moduleUsdMoved ?? 0; m.moduleFlagged += d.moduleFlagged ?? 0; m.moduleUsdAtRisk += d.moduleUsdAtRisk ?? 0;
    for (const [r, n] of Object.entries(d.moduleByRule ?? {})) m.moduleByRule[r] = (m.moduleByRule[r] ?? 0) + n;
  }
  const coverage = t.allSafeExecutions ? Math.round((t.safeTxs / t.allSafeExecutions) * 1000) / 1000 : null;
  return { last7Days: { ...t, usdScanned: round2(t.usdScanned), usdAtRisk: round2(t.usdAtRisk), usdOtherTokens: round2(t.usdOtherTokens), coverage },
    modulesLast7Days: { ...m, moduleUsdMoved: round2(m.moduleUsdMoved), moduleUsdAtRisk: round2(m.moduleUsdAtRisk) } };
}

main().catch((e) => { console.error(`tracker failed: ${e?.message ?? e}`); process.exit(1); });
