// "Check your Safe": a read-only risk report on a Safe's setup.
// - Read-only: eth_getCode / eth_getStorageAt / eth_getBalance / eth_blockNumber / eth_chainId. No keys, no transactions.
// - Settings come from STORAGE (spec A6), never from the Safe's own functions: a hijacked Safe runs attacker code and
//   could lie through its getters.
// - Every read is pinned to one block, so the report is a consistent snapshot.
// - Fail closed: anything unreadable becomes "couldn't verify", never "ok".
// - Official addresses come only from @safe-global/safe-deployments (pinned 1.37.67), never from memory.
import {
  getCompatibilityFallbackHandlerDeployments, getDefaultCallbackHandlerDeployments, getExtensibleFallbackHandlerDeployments,
  getSafeL2SingletonDeployments, getSafeSingletonDeployments, getTokenCallbackHandlerDeployments,
} from "@safe-global/safe-deployments";
import { encodeAbiParameters, formatUnits, getAddress, keccak256, type Hex } from "viem";
import type { Chain } from "./chains";

// Safe storage layout (v1.x, SafeStorage.sol; verified against v1.4.1, spec A15).
const SLOT = { singleton: 0n, modules: 1n, owners: 2n, ownerCount: 3n, threshold: 4n, nonce: 5n };
const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const FALLBACK_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const SENTINEL = "0x0000000000000000000000000000000000000001";
const MAX_LIST = 100; // owners / modules walked at most; more → "couldn't verify"
const SAFE_VERSIONS = ["1.0.0", "1.1.1", "1.2.0", "1.3.0", "1.4.1", "1.5.0"];
const LATEST = "1.5.0";
// SafeProxy runtime code answers masterCopy() (selector 0xa619486e) itself; every official proxy since v1.1.1 has it.
const PROXY_SELECTOR = "a619486e";

export type Level = "critical" | "high" | "warning" | "info" | "ok" | "unverified";
export type Finding = { level: Level; title: string; detail: string };
export type Report = {
  chain: { id: number; name: string; explorer: string };
  address: string;
  block: string;
  isSafe: boolean;
  findings: Finding[];
  facts: {
    version: string | null; singleton: string | null; singletonType: string | null;
    owners: { address: string; kind: string }[] | null; threshold: number | null;
    modules: string[] | null; guard: string | null; fallbackHandler: string | null; fallbackHandlerName: string | null;
    nonce: string | null; balance: string | null;
  };
};

// ---------- official address book (per chain) ----------
type Known = { name: string; version: string; codeHash?: string };
function addOfficial(map: Map<string, Known>, dep: ReturnType<typeof getSafeSingletonDeployments>, chainId: number, label: string) {
  if (!dep) return;
  const raw = dep.networkAddresses[String(chainId)];
  if (!raw) return;
  const hashes = new Map(Object.values(dep.deployments).filter(Boolean).map((d) => [d!.address.toLowerCase(), d!.codeHash]));
  for (const a of Array.isArray(raw) ? raw : [raw]) {
    map.set(a.toLowerCase(), { name: `${label} v${dep.version}`, version: dep.version, codeHash: hashes.get(a.toLowerCase()) });
  }
}
function officialSingletons(chainId: number) {
  const m = new Map<string, Known>();
  for (const v of SAFE_VERSIONS) {
    addOfficial(m, getSafeSingletonDeployments({ version: v, network: String(chainId) }), chainId, "Safe");
    addOfficial(m, getSafeL2SingletonDeployments({ version: v, network: String(chainId) }), chainId, "SafeL2");
  }
  return m;
}
function officialHandlers(chainId: number) {
  const m = new Map<string, Known>();
  for (const v of SAFE_VERSIONS) {
    const f = { version: v, network: String(chainId) };
    addOfficial(m, getCompatibilityFallbackHandlerDeployments(f), chainId, "CompatibilityFallbackHandler");
    addOfficial(m, getDefaultCallbackHandlerDeployments(f), chainId, "DefaultCallbackHandler");
    addOfficial(m, getTokenCallbackHandlerDeployments(f), chainId, "TokenCallbackHandler");
    addOfficial(m, getExtensibleFallbackHandlerDeployments(f), chainId, "ExtensibleFallbackHandler");
  }
  return m;
}

// ---------- JSON-RPC (batched, with timeout) ----------
type Call = { method: string; params: unknown[] };
async function rpc(url: string, calls: Call[]): Promise<unknown[]> {
  // Public RPCs have occasional hiccups: one retry after a short pause, then give up (the caller fails closed).
  try { return await rpcOnce(url, calls); } catch {
    await new Promise((r) => setTimeout(r, 400));
    return rpcOnce(url, calls);
  }
}
async function rpcOnce(url: string, calls: Call[]): Promise<unknown[]> {
  const body = calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: c.method, params: c.params }));
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!r.ok) throw new Error(`RPC HTTP ${r.status}`);
  const j = (await r.json()) as { id: number; result?: unknown; error?: { message: string } }[];
  if (!Array.isArray(j)) throw new Error("RPC did not answer the batch");
  const out: unknown[] = new Array(calls.length);
  for (const e of j) {
    if (e.error) throw new Error(`RPC error: ${e.error.message}`);
    out[e.id] = e.result;
  }
  if (out.some((v) => v === undefined)) throw new Error("RPC answer incomplete");
  return out;
}
const hex = (n: bigint): Hex => `0x${n.toString(16)}`;
const word = (v: unknown) => { if (typeof v !== "string" || !/^0x[0-9a-fA-F]*$/.test(v)) throw new Error("bad RPC value"); return BigInt(v === "0x" ? "0x0" : v); };
const addrOf = (v: unknown) => getAddress(`0x${word(v).toString(16).padStart(64, "0").slice(24)}`);
const isZero = (a: string) => /^0x0{40}$/i.test(a);
const mapSlot = (key: string, slot: bigint) => keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [key as Hex, slot]));

// ---------- the check ----------
export async function checkSafe(chain: Chain, url: string, address: string): Promise<Report> {
  const safe = getAddress(address);
  const findings: Finding[] = [];
  const add = (level: Level, title: string, detail: string) => findings.push({ level, title, detail });

  const [cid, bn] = await rpc(url, [{ method: "eth_chainId", params: [] }, { method: "eth_blockNumber", params: [] }]);
  if (Number(word(cid)) !== chain.id) throw new Error("the RPC answered for a different chain");
  const block = hex(word(bn));
  const at = (slot: bigint | string): Call => ({ method: "eth_getStorageAt", params: [safe, typeof slot === "string" ? slot : hex(slot), block] });

  const [code, s0, sOwnerCount, sThreshold, sNonce, sGuard, sFallback, bal] = await rpc(url, [
    { method: "eth_getCode", params: [safe, block] },
    at(SLOT.singleton), at(SLOT.ownerCount), at(SLOT.threshold), at(SLOT.nonce), at(GUARD_SLOT), at(FALLBACK_SLOT),
    { method: "eth_getBalance", params: [safe, block] },
  ]);
  const facts: Report["facts"] = { version: null, singleton: null, singletonType: null, owners: null, threshold: null, modules: null, guard: null, fallbackHandler: null, fallbackHandlerName: null, nonce: null, balance: null };
  const base = { chain: { id: chain.id, name: chain.name, explorer: chain.explorer }, address: safe, block: word(bn).toString() };
  facts.balance = `${formatUnits(word(bal), 18)} ${chain.native}`;

  if (typeof code !== "string" || code === "0x") {
    add("info", "Not a Safe", `There is no contract at this address on ${chain.name}. It may be a personal wallet, or the Safe may live on another chain.`);
    return { ...base, isSafe: false, findings, facts };
  }
  const singleton = addrOf(s0);
  facts.singleton = singleton;
  const official = officialSingletons(chain.id).get(singleton.toLowerCase());
  const proxyLike = code.length <= 2 + 2 * 400 && code.toLowerCase().includes(PROXY_SELECTOR);

  if (!official) {
    if (proxyLike) {
      add("critical", "Safe code has been replaced", `This looks like a Safe proxy, but its implementation (storage slot 0) points to ${singleton}, which is not an official Safe release on ${chain.name}. This is the pattern of the Bybit hack: whoever wrote that contract controls the funds. Do not sign anything until this is understood.`);
    } else {
      add("info", "Not a Safe", "This contract is not a Safe proxy using an official Safe release, so the Safe checks don't apply.");
    }
    return { ...base, isSafe: proxyLike, findings, facts };
  }
  facts.version = official.version;
  facts.singletonType = official.name;

  // Does the singleton on-chain really carry the official code? (Address match is expected to imply this.)
  const [sCode] = await rpc(url, [{ method: "eth_getCode", params: [singleton, block] }]);
  if (typeof sCode !== "string" || sCode === "0x") add("critical", "Implementation has no code", `The official address ${singleton} holds no code on ${chain.name}. The Safe cannot work as expected.`);
  else if (official.codeHash && keccak256(sCode as Hex).toLowerCase() !== official.codeHash.toLowerCase())
    add("unverified", "Implementation code differs from the official build", `The code at ${singleton} doesn't match the code hash in Safe's deployment list for ${official.name}. This can happen on chains with special deployments; verify manually.`);
  else add("ok", `Official Safe implementation (${official.name})`, "Storage slot 0 points to an official Safe release, and its on-chain code matches the official code hash.");

  const vNum = official.version.split(".").map(Number);
  if (vNum[0] === 1 && vNum[1]! < 3) add("warning", `Old Safe version (v${official.version})`, "Versions before v1.3.0 can't use transaction guards and miss later safety fixes. Consider migrating to a current version.");
  else if (official.version !== LATEST) add("info", `Safe v${official.version}`, `A newer version (v${LATEST}) exists. v${official.version} is still a supported release.`);

  // Owners and modules: linked lists in storage starting at the sentinel 0x…01.
  async function walk(slot: bigint): Promise<string[] | null> {
    const out: string[] = [];
    let cur = SENTINEL;
    for (let i = 0; i <= MAX_LIST; i++) {
      const [v] = await rpc(url, [at(mapSlot(cur, slot))]);
      const next = addrOf(v);
      if (next.toLowerCase() === SENTINEL) return out; // end of a well-formed list
      if (isZero(next)) return null; // broken or uninitialised list → "couldn't verify" (fail closed)
      out.push(next);
      cur = next;
    }
    return null;
  }
  const [owners, modules] = await Promise.all([walk(SLOT.owners), walk(SLOT.modules)]);
  const threshold = Number(word(sThreshold));
  const ownerCount = Number(word(sOwnerCount));
  facts.threshold = threshold;
  facts.nonce = word(sNonce).toString();

  // Owners
  if (!owners || owners.length !== ownerCount) {
    add("unverified", "Owner list couldn't be read completely", "The owner list in storage didn't match the stored owner count (or is longer than this tool walks). Check the owners manually.");
  } else {
    const codes = owners.length ? await rpc(url, owners.map((o) => ({ method: "eth_getCode", params: [o, block] }))) : [];
    const contractOwners = owners.filter((_, i) => typeof codes[i] === "string" && codes[i] !== "0x" && !(codes[i] as string).toLowerCase().startsWith("0xef0100"));
    const nestedSlots = contractOwners.length ? await rpc(url, contractOwners.map((o) => ({ method: "eth_getStorageAt", params: [o, "0x0", block] }))) : [];
    const singletons = officialSingletons(chain.id);
    facts.owners = owners.map((o, i) => {
      const c = codes[i] as string;
      if (!c || c === "0x") return { address: o, kind: "key (EOA)" };
      if (c.toLowerCase().startsWith("0xef0100")) return { address: o, kind: `key with EIP-7702 delegation to ${getAddress(`0x${c.slice(8, 48)}`)}` };
      const k = contractOwners.indexOf(o);
      const nested = singletons.has(addrOf(nestedSlots[k]).toLowerCase());
      return { address: o, kind: nested ? "another Safe (nested)" : "contract" };
    });
    const delegated = facts.owners.filter((o) => o.kind.startsWith("key with EIP-7702"));
    const contracts = facts.owners.filter((o) => o.kind === "contract");
    if (threshold === 0 || ownerCount === 0) add("critical", "Safe is not set up", "The threshold or owner count is zero. This Safe has not been initialised correctly.");
    else if (threshold === 1 && ownerCount === 1) add("high", "A single key controls this Safe (1 of 1)", "One stolen or phished key can move everything. Add owners and raise the threshold.");
    else if (threshold === 1) add("high", `Any one owner can act alone (1 of ${ownerCount})`, "A single stolen or fooled signer is enough to move funds. A threshold of at least 2 is the usual minimum.");
    else if (threshold === ownerCount) add("warning", `Every owner must sign (${threshold} of ${ownerCount})`, "If one owner loses their key, the funds are locked for good. Consider one spare signer (for example, 2 of 3).");
    else add("ok", `${threshold} of ${ownerCount} owners must sign`, "The threshold requires more than one signer and leaves room for a lost key.");
    if (delegated.length) add("info", `${delegated.length} owner(s) use an EIP-7702 delegation`, "These owner keys have delegated their account to contract code. Both the key and that code matter for the Safe's security.");
    if (contracts.length) add("info", `${contracts.length} owner(s) are contracts`, "Contract owners sign through their own logic. Their security depends on that contract; review each one.");
  }

  // Modules
  if (!modules) add("unverified", "Module list couldn't be read completely", "The module list is longer than this tool walks, or is malformed. Check the enabled modules manually.");
  else {
    facts.modules = modules;
    if (modules.length === 0) add("ok", "No modules enabled", "Nothing can move funds without the owners' signatures.");
    else add("high", `${modules.length} module(s) enabled`, "Each module can move funds WITHOUT owner signatures, and in Safe v1.4.1 and earlier, modules bypass transaction guards. Make sure each one is known, audited and still needed.");
  }

  // Guard (exists since v1.3.0)
  const guard = addrOf(sGuard);
  if (vNum[1]! >= 3) {
    if (isZero(guard)) add("info", "No transaction guard", "Nothing checks transactions at execution time: whatever enough owners sign will run. A guard (such as Gorget) can block disguised or out-of-policy transactions on-chain.");
    else {
      facts.guard = guard;
      const [gCode] = await rpc(url, [{ method: "eth_getCode", params: [guard, block] }]);
      if (typeof gCode !== "string" || gCode === "0x") add("high", "Guard address has no code", `The guard is set to ${guard}, which holds no contract. Transactions may fail to execute.`);
      else add("warning", "A transaction guard is set", `Guard ${guard} checks every owner-signed transaction. Make sure it's a contract you know and trust: a faulty guard can block the Safe.`);
    }
  }

  // Fallback handler (exists since v1.1.1)
  const handler = addrOf(sFallback);
  if (!(vNum[1]! === 0)) {
    if (isZero(handler)) add("info", "No fallback handler", "Fine for basic use, but some features (signing messages, receiving NFTs safely) need the official handler.");
    else {
      facts.fallbackHandler = handler;
      const known = officialHandlers(chain.id).get(handler.toLowerCase());
      facts.fallbackHandlerName = known?.name ?? null;
      if (known) add("ok", `Official fallback handler (${known.name})`, "The fallback handler is an official Safe release.");
      else add("warning", "Unknown fallback handler", `The fallback handler ${handler} is not an official Safe release. It answers calls the Safe doesn't handle itself, including signature checks; review it.`);
    }
  }

  const order: Level[] = ["critical", "high", "warning", "unverified", "info", "ok"];
  findings.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  return { ...base, isSafe: true, findings, facts };
}
