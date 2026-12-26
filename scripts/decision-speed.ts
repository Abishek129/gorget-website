// Step 32: measure Gorget's decision time on the PUBLIC demo (Base Sepolia), the way /check is used: N decisions,
// spaced so that each one starts from a fresh chain snapshot (like separate visitors). It uses only transactions
// Gorget BLOCKS (a payment to an unknown address; the Bybit-style DELEGATECALL), so nothing is approved or executed
// and no gas is spent. Needs the public Gorget running (bash scripts/start-demo.sh).
//   node --experimental-strip-types scripts/decision-speed.ts [n=20] [gapMs=6000] [gorgetUrl=http://127.0.0.1:8811]
import { readFileSync } from "node:fs";
import { encodeFunctionData, encodePacked, getAddress, keccak256, parseAbi, size, toHex, type Address } from "viem";

const N = Number(process.argv[2] ?? 20);
const GAP = Number(process.argv[3] ?? 6000);
const GORGET = process.argv[4] ?? "http://127.0.0.1:8811";
const dep = JSON.parse(readFileSync(new URL("../deployments/base-sepolia.json", import.meta.url), "utf8"));
const label = (l: string) => getAddress(keccak256(toHex(`gorget-demo:${l}`)).slice(0, 42)); // same as the runner
const stranger = label("stranger");
const abi = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function approve(address spender, uint256 amount) returns (bool)", "function multiSend(bytes transactions)"]);
const MULTISEND_CALL_ONLY = getAddress("0x9641d764fc13c8B624c04430C7356C1C7C8102e2"); // Safe v1.4.1 (spec A15)
const ms = (to: Address, data: `0x${string}`) => encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, to, 0n, BigInt(size(data)), data]);
const ZERO = "0x0000000000000000000000000000000000000000";

const txs: { name: string; to: Address; data: `0x${string}`; operation: 0 | 1 }[] = [
  { name: "unknown recipient", to: dep.mockUsdc, data: encodeFunctionData({ abi, functionName: "transfer", args: [stranger, 500_000_000n] }), operation: 0 },
  { name: "Bybit-style", to: dep.attackerSlotWriter, data: encodeFunctionData({ abi, functionName: "transfer", args: [dep.drainImpl, 0n] }), operation: 1 },
  // Step 33: the payroll batch with a hidden permission (as in the walkthrough), so the mix matches real use.
  { name: "hidden permission", to: MULTISEND_CALL_ONLY, operation: 1, data: encodeFunctionData({ abi, functionName: "multiSend", args: [
    ms(dep.mockUsdc, encodeFunctionData({ abi, functionName: "transfer", args: [label("designer"), 10_000_000n] })) +
    ms(dep.mockUsdc, encodeFunctionData({ abi, functionName: "approve", args: [label("attacker"), 1_000_000_000_000n] })).slice(2) as `0x${string}`] }) },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!; };

const health = await fetch(`${GORGET}/health`).then((r) => r.json());
if (health.status !== "ok") { console.error(`Gorget not ok: ${JSON.stringify(health).slice(0, 200)}`); process.exit(1); }
const decisions: number[] = [];
const steps: Record<string, number[]> = {};
const requests: number[] = [];
for (let i = 0; i < N; i++) {
  if (i) await sleep(GAP);
  const nonce = Number((await fetch(`${GORGET}/health`).then((r) => r.json())).safeNonce);
  const t = txs[i % txs.length]!;
  const body = { safe: dep.safe, tx: { to: t.to, value: "0", data: t.data, operation: t.operation, safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: ZERO, refundReceiver: ZERO, nonce } };
  const r = await fetch(`${GORGET}/check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  if (r.decision !== "block") { console.error(`unexpected decision ${r.decision}: ${JSON.stringify(r.reasons)}`); process.exit(1); }
  decisions.push(r.latencyMs.decision);
  for (const [k, v] of Object.entries(r.latencyMs.simulateSteps ?? {})) if (typeof v === "number" && k !== "roundTrips") (steps[k] ??= []).push(v);
  const rt = r.latencyMs.simulateSteps?.roundTrips; if (typeof rt === "number") requests.push(rt);
  console.log(`${String(i + 1).padStart(2)}. ${t.name.padEnd(18)} decision ${Math.round(r.latencyMs.decision)} ms${typeof r.latencyMs.simulateSteps?.roundTrips === "number" ? ` · ${r.latencyMs.simulateSteps.roundTrips} round trips` : ""}`);
}
const f = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
console.log(`\nDecisions: ${N} · median ${f(pct(decisions, 50))} · P95 ${f(pct(decisions, 95))} · max ${f(Math.max(...decisions))}`);
for (const [k, v] of Object.entries(steps)) console.log(`  ${k.padEnd(10)} median ${f(pct(v, 50))}`);
if (requests.length) console.log(`  simulator round trips per decision: median ${pct(requests, 50)}, max ${Math.max(...requests)}`);
