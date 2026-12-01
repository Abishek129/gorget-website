// Scenario catalogue (spec section 8 + amendments) and the calldata builders they use.
// Metadata is plain data so a website or a /scenarios endpoint can reuse it.
import { encodeFunctionData, encodePacked, parseAbi, type Address, type Hex } from "viem";
import { erc20Abi } from "./localnet.js";
import { guardAbi, safeAbi } from "./owners.js";

export type ScenarioMeta = { id: string; title: string; attempt: string; expected: string; localOnly?: boolean };

export const SCENARIOS: ScenarioMeta[] = [
  { id: "0", title: "Normal payment", attempt: "Pay 8,000 USDC to the allowlisted designer.", expected: "Executes" },
  { id: "multisend", title: "Legitimate batch", attempt: "One MultiSend paying two allowlisted payees (1,000 + 2,000 USDC).", expected: "Executes" },
  { id: "1", title: "Over the limit", attempt: "Pay 60,000 USDC to an allowlisted address.", expected: "Blocked: R7" },
  { id: "2", title: "Splitting", attempt: "Ten payments of 6,000 USDC within one hour.", expected: "First 5 execute, then R9", localOnly: true },
  { id: "2b", title: "Daily cap", attempt: "45,000 USDC spread over ~18 h, then 8,000 more.", expected: "Blocked: R8", localOnly: true },
  { id: "3", title: "Unknown recipient", attempt: "Pay 500 USDC to an address nobody allowlisted.", expected: "Blocked: R6" },
  { id: "4", title: "Bybit replay", attempt: "Owners sign a DELEGATECALL whose transfer() rewrites the Safe's slot 0.", expected: "Blocked: R2 + R3" },
  { id: "5", title: "Fake or reused approval", attempt: "Execute with no approval, another tx's approval, an expired one, a replay, or a forged one.", expected: "Reverts on-chain", localOnly: true },
  { id: "6", title: "Gorget down", attempt: "Backend stopped; owners sign and submit a valid payment.", expected: "Reverts (fails closed)" },
  { id: "7", title: "Prompt-injected agent", attempt: "An 'agent' proposes paying 2,000 USDC to the attacker.", expected: "Blocked: R6" },
  { id: "8", title: "Guard / owner tampering", attempt: "setGuard(0), setGuard(attacker's guard), add attacker as owner, enable attacker module.", expected: "Blocked: R5 / R5 / R4 / R5" },
  { id: "8b", title: "Emergency exit", attempt: "Schedule removal, wait 10 minutes, remove the guard.", expected: "Executes (then guard re-attached)", localOnly: true },
  { id: "9", title: "Token approval", attempt: "Approve the attacker to spend 1,000,000 USDC, directly and hidden in a batch.", expected: "Blocked: R10" },
  { id: "A3", title: "Hidden timer", attempt: "scheduleRemoval hidden inside a MultiSend batch.", expected: "Blocked: R11" },
];

export const USDC = (n: bigint) => n * 10n ** 6n;
export const pay = (to: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
export const approve = (spender: Address, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] });
export const setGuard = (g: Address) => encodeFunctionData({ abi: safeAbi, functionName: "setGuard", args: [g] });
export const addOwner = (o: Address, t: bigint) => encodeFunctionData({ abi: safeAbi, functionName: "addOwnerWithThreshold", args: [o, t] });
export const enableModule = (m: Address) => encodeFunctionData({ abi: safeAbi, functionName: "enableModule", args: [m] });
export const scheduleRemoval = encodeFunctionData({ abi: guardAbi, functionName: "scheduleRemoval" });
/** The Bybit pattern: looks like transfer(address,uint256) but writes `to` into storage slot 0. */
export const bybitTransfer = (impl: Address) =>
  encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256)"]), functionName: "transfer", args: [impl, 0n] });

/** MultiSendCallOnly packed entry: operation(1) | to(20) | value(32) | dataLength(32) | data. */
export const msEntry = (to: Address, value: bigint, data: Hex) =>
  encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, to, value, BigInt((data.length - 2) / 2), data]);
export const multiSend = (entries: Hex[]) =>
  encodeFunctionData({ abi: parseAbi(["function multiSend(bytes transactions)"]), functionName: "multiSend", args: [`0x${entries.map((e) => e.slice(2)).join("")}`] });
