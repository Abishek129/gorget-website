// Decoding of Safe transaction events and MultiSend batches (Step 37). Pure functions, no network.
import { decodeAbiParameters, decodeFunctionData, getAddress, hexToBigInt, parseAbi, size, slice, type Address, type Hex } from "viem";
import { SEL } from "./config.ts";

export type SafeTx = {
  to: Address;
  value: bigint;
  data: Hex;
  operation: number;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
};

/** One call the Safe makes: the transaction itself, or one item of a MultiSend batch. */
export type Call = { operation: number; to: Address; value: bigint; data: Hex };

const EVENT_PARAMS = [
  { type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "uint8" }, { type: "uint256" },
  { type: "uint256" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "bytes" }, { type: "bytes" },
] as const;

/** Data of `SafeMultiSigTransaction` (same layout in Safe v1.3.0, v1.4.1, v1.5.0; no indexed fields). */
export function decodeSafeTxEvent(data: Hex): SafeTx {
  const [to, value, txData, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] = decodeAbiParameters(EVENT_PARAMS, data);
  return { to: getAddress(to), value, data: txData, operation, safeTxGas, baseGas, gasPrice, gasToken: getAddress(gasToken), refundReceiver: getAddress(refundReceiver) };
}

const EXEC_ABI = parseAbi([
  // Safe.sol v1.3.0 / v1.4.1 / v1.5.0 (same signature in all three)
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)",
]);

/** Input of a direct `execTransaction` call (Step 38c). Throws if the input isn't exactly that call. */
export function decodeExecTransactionInput(input: Hex): SafeTx {
  if (selector(input) !== SEL.execTransaction) throw new Error("not an execTransaction call");
  const { args } = decodeFunctionData({ abi: EXEC_ABI, data: input });
  const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] = args;
  return { to: getAddress(to), value, data, operation, safeTxGas, baseGas, gasPrice, gasToken: getAddress(gasToken), refundReceiver: getAddress(refundReceiver) };
}

/** Unpack `multiSend(bytes)`: each item is operation (1 byte) ‖ to (20) ‖ value (32) ‖ dataLength (32) ‖ data. Throws on malformed input. */
export function unpackMultiSend(data: Hex): Call[] {
  if (slice(data, 0, 4) !== SEL.multiSend) throw new Error("not a multiSend call");
  const [blob] = decodeAbiParameters([{ type: "bytes" }], slice(data, 4));
  const out: Call[] = [];
  const n = size(blob);
  let i = 0;
  while (i < n) {
    if (i + 85 > n) throw new Error("truncated multiSend item");
    const operation = Number(hexToBigInt(slice(blob, i, i + 1)));
    const to = getAddress(slice(blob, i + 1, i + 21));
    const value = hexToBigInt(slice(blob, i + 21, i + 53));
    const len = Number(hexToBigInt(slice(blob, i + 53, i + 85)));
    if (i + 85 + len > n) throw new Error("truncated multiSend data");
    const d = len ? slice(blob, i + 85, i + 85 + len) : "0x";
    out.push({ operation, to, value, data: d });
    i += 85 + len;
  }
  return out;
}

export function selector(data: Hex): Hex | null {
  return size(data) >= 4 ? slice(data, 0, 4) : null;
}

/** First argument as an address and second as a uint256 (approve / increaseAllowance / setApprovalForAll). */
export function addrAndWord(data: Hex): { a: Address; n: bigint } | null {
  if (size(data) < 68) return null;
  const [a, n] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], slice(data, 4, 68));
  return { a: getAddress(a), n };
}

/** Permit2 approve(address token, address spender, uint160 amount, uint48 expiration). */
export function permit2Approve(data: Hex): { token: Address; spender: Address; amount: bigint } | null {
  if (size(data) < 132) return null;
  const [token, spender, amount] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint160" }, { type: "uint48" }], slice(data, 4, 132));
  return { token: getAddress(token), spender: getAddress(spender), amount };
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
