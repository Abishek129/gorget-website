// Checks shared by the treasury path (R6–R9) and, later, the AI-agent path (AR3, AR4, AR7, AR8).
// Pure functions: no I/O, no clocks. Amounts are integer micro-USD.
import type { Address } from "viem";
import { MICRO } from "./policy.js";

export type Reason = { rule: string; message: string };

export function fmtUsd(micro: bigint): string {
  const neg = micro < 0n, m = neg ? -micro : micro;
  const whole = (m / MICRO).toLocaleString("en-US");
  const cents = ((m % MICRO) / 10_000n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}$${whole}.${cents}`;
}

/** One reason per distinct address that is not on the allowlist. */
export function checkAllowlist(rule: string, what: string, addresses: Address[], allowed: Set<Address>): Reason[] {
  return [...new Set(addresses)].filter((a) => !allowed.has(a))
    .map((a) => ({ rule, message: `${what} ${a} is not on the allowlist` }));
}

export function checkPerTxCap(rule: string, amountMicro: bigint, capMicro: bigint): Reason[] {
  return amountMicro > capMicro
    ? [{ rule, message: `Outflow ${fmtUsd(amountMicro)} exceeds per-transaction cap ${fmtUsd(capMicro)}` }]
    : [];
}

export function checkDailyCap(rule: string, spent24hMicro: bigint, amountMicro: bigint, capMicro: bigint): Reason[] {
  const total = spent24hMicro + amountMicro;
  return total > capMicro
    ? [{ rule, message: `Last 24 h ${fmtUsd(spent24hMicro)} + this ${fmtUsd(amountMicro)} = ${fmtUsd(total)} exceeds daily cap ${fmtUsd(capMicro)}` }]
    : [];
}

export function checkRate(rule: string, countLastHour: number, maxPerHour: number): Reason[] {
  return countLastHour >= maxPerHour
    ? [{ rule, message: `${countLastHour} transactions in the last hour; limit is ${maxPerHour} per hour` }]
    : [];
}
