// Phase 3 checks (spec section 10 / A17): with the guard attached,
//  (a) a fully signed payment WITHOUT Gorget approval reverts (NotApproved), no money moves;
//  (b) the approver writes an approval with `cast send`;
//  (c) the same signed payment then executes and the approval is used up;
//  (d) the emergency exit works with the real tools, then the guard is re-attached.
// LOCAL Base Sepolia fork only.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import Safe from "@safe-global/protocol-kit";
import {
  BaseError, ContractFunctionRevertedError, encodeFunctionData, getAddress, zeroAddress,
  type Address, type Hex,
} from "viem";
import {
  assertLocalBaseSepoliaFork, publicClient, walletFor, WHO, SLOT, RPC_URL, loadDeployments,
  readAddressSlot, usdcAbi, safeAbi, guardAbi, safeTxHashLocal, fmtUsdc, check, ok,
} from "./lib/common.js";

await assertLocalBaseSepoliaFork();
const dep = loadDeployments();
if (!dep.guard) throw new Error("no guard in deployments/local.json: run attach-guard first");
const { safe: safeAddress, usdc, guard } = dep as Required<typeof dep>;
check((await readAddressSlot(safeAddress, SLOT.guard)) === guard, "guard is attached to the Safe");

const kitFor = (pk: string) => Safe.init({ provider: RPC_URL, signer: pk, safeAddress });
const priya = await kitFor(WHO.priya.privateKey);
const arjun = await kitFor(WHO.arjun.privateKey);
const execAbi = [...safeAbi, ...guardAbi] as const; // so viem can decode the guard's errors
const usdcBal = (a: Address) => publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "balanceOf", args: [a] });
const nonce = () => publicClient.readContract({ address: safeAddress, abi: safeAbi, functionName: "nonce" });
const approvalOf = (h: Hex) => publicClient.readContract({ address: guard, abi: guardAbi, functionName: "approvals", args: [h] });
const castBin = join(homedir(), ".foundry", "bin", process.platform === "win32" ? "cast.exe" : "cast");

type Signed = Awaited<ReturnType<typeof priya.signTransaction>>;
async function signBoth(to: Address, data: Hex): Promise<Signed> {
  let t = await priya.createTransaction({ transactions: [{ to, value: "0", data }] });
  t = await priya.signTransaction(t);
  return arjun.signTransaction(t);
}
function execArgs(t: Signed) {
  const d = t.data;
  return [d.to as Address, BigInt(d.value), d.data as Hex, d.operation, BigInt(d.safeTxGas), BigInt(d.baseGas),
    BigInt(d.gasPrice), (d.gasToken || zeroAddress) as Address, (d.refundReceiver || zeroAddress) as Address,
    t.encodedSignatures() as Hex] as const;
}
/** Ask the Safe (eth_call, nothing sent) and return the revert's error name, or null if it would succeed. */
async function revertName(t: Signed): Promise<string | null> {
  try {
    await publicClient.simulateContract({ address: safeAddress, abi: execAbi, functionName: "execTransaction", account: WHO.arjun.address, args: execArgs(t) });
    return null;
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.reason ?? "unknown";
    throw e; // not a contract revert (RPC problem etc.): fail loudly
  }
}
async function execOk(t: Signed, what: string) {
  const res = await arjun.executeTransaction(t);
  const rc = await publicClient.waitForTransactionReceipt({ hash: res.hash as Hex });
  check(rc.status === "success", `${what} executed (tx ${res.hash.slice(0, 10)}…)`);
}

// ---------------------------------------------------------------- (a) no approval → refused
console.log("\n(a) Priya + Arjun sign 100 mUSDC to the designer, Gorget has NOT approved it");
const amount = 100n * 1_000_000n;
const payData = encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [WHO.designer.address, amount] });
const pay = await signBoth(usdc, payData);
check(pay.signatures.size === 2, "2 valid owner signatures");
const safeBefore = await usdcBal(safeAddress), designerBefore = await usdcBal(WHO.designer.address), nonceBefore = await nonce();

check((await revertName(pay)) === "NotApproved", "Safe refuses it: guard reverts with NotApproved");
// Also send it for real (fixed gas skips estimation) so it is mined and fails on-chain.
const sentHash = await walletFor(WHO.arjun).writeContract({
  address: safeAddress, abi: execAbi, functionName: "execTransaction", args: execArgs(pay), gas: 1_000_000n,
});
const sent = await publicClient.waitForTransactionReceipt({ hash: sentHash });
check(sent.status === "reverted", `sent on-chain anyway → mined as REVERTED (tx ${sentHash.slice(0, 10)}…)`);
check((await usdcBal(safeAddress)) === safeBefore && (await usdcBal(WHO.designer.address)) === designerBefore, "no money moved");
check((await nonce()) === nonceBefore, "Safe nonce unchanged (the whole transaction was undone)");

// ---------------------------------------------------------------- (b) approve with cast
console.log("\n(b) Gorget approver writes an approval for exactly this transaction, using `cast send`");
const d = pay.data;
const fields = { to: getAddress(d.to), value: BigInt(d.value), data: d.data as Hex, operation: d.operation as 0 | 1, nonce: BigInt(d.nonce) };
check(BigInt(d.safeTxGas) === 0n && BigInt(d.baseGas) === 0n && BigInt(d.gasPrice) === 0n
  && getAddress(d.gasToken || zeroAddress) === zeroAddress && getAddress(d.refundReceiver || zeroAddress) === zeroAddress,
  "all gas/refund fields are 0 (rule R0)");
const hLocal = safeTxHashLocal(safeAddress, fields);
const hChain = await publicClient.readContract({
  address: safeAddress, abi: safeAbi, functionName: "getTransactionHash",
  args: [fields.to, fields.value, fields.data, fields.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, fields.nonce],
});
const hKit = await priya.getTransactionHash(pay);
check(hLocal === hChain && hChain === hKit, `safeTxHash: local EIP-712 = Safe contract = Protocol Kit (${hLocal.slice(0, 10)}…)`);

const now = (await publicClient.getBlock()).timestamp;
const expiry = now + 300n;
const castOut = execFileSync(castBin, [
  "send", guard, "approve(bytes32,uint64)", hLocal, expiry.toString(),
  "--private-key", WHO.approver.privateKey, "--rpc-url", RPC_URL, "--json",
], { encoding: "utf8" });
const castRc = JSON.parse(castOut) as { status: string; transactionHash: string };
check(castRc.status === "0x1" || castRc.status === "1", `cast send approve(...) mined (tx ${castRc.transactionHash.slice(0, 10)}…)`);
check((await approvalOf(hLocal)) === expiry, `guard stores the approval, expiring in 300 s`);

// ---------------------------------------------------------------- (c) same signed tx → executes
console.log("\n(c) The SAME signed payment is submitted again");
check((await revertName(pay)) === null, "Safe would now accept it");
await execOk(pay, "payment");
check((await usdcBal(safeAddress)) === safeBefore - amount, `Safe balance down by ${fmtUsdc(amount)}`);
check((await usdcBal(WHO.designer.address)) === designerBefore + amount, `designer received ${fmtUsdc(amount)}`);
check((await approvalOf(hLocal)) === 0n, "approval used up (deleted)");

// ---------------------------------------------------------------- (d) emergency exit
console.log("\n(d) Emergency exit with the real tools, then re-attach");
const delay = BigInt(dep.guardRemovalDelay ?? 600);
const scheduleTx = await signBoth(guard, encodeFunctionData({ abi: guardAbi, functionName: "scheduleRemoval" }));
await execOk(scheduleTx, "scheduleRemoval (no Gorget approval needed: exception A)");
const readyAt = await publicClient.readContract({ address: guard, abi: guardAbi, functionName: "removalReadyAt" });
check(readyAt > 0n, `removal scheduled; allowed from timestamp ${readyAt}`);

let disable = await priya.createDisableGuardTx();
check(disable.data.data === encodeFunctionData({ abi: [{ type: "function", name: "setGuard", stateMutability: "nonpayable", inputs: [{ name: "guard", type: "address" }], outputs: [] }], functionName: "setGuard", args: [zeroAddress] }),
  "Protocol Kit's disable-guard tx is exactly setGuard(0x0)");
disable = await arjun.signTransaction(await priya.signTransaction(disable));
check((await revertName(disable)) === "NotApproved", "setGuard(0) BEFORE the wait → refused");

await publicClient.request({ method: "evm_increaseTime" as never, params: [Number(delay)] as never });
await publicClient.request({ method: "evm_mine" as never, params: [] as never });
ok(`local clock moved forward ${delay} s (Anvil only)`);
await execOk(disable, "setGuard(0) after the wait");
check((await readAddressSlot(safeAddress, SLOT.guard)) === zeroAddress, "guard removed from the Safe");
check((await publicClient.readContract({ address: guard, abi: guardAbi, functionName: "removalReadyAt" })) === 0n, "timer reset to 0 (A3.1)");

let reattach = await priya.createEnableGuardTx(guard);
reattach = await arjun.signTransaction(await priya.signTransaction(reattach));
await execOk(reattach, "re-attach guard");
check((await readAddressSlot(safeAddress, SLOT.guard)) === guard, "guard is back on the Safe");
const stale = await arjun.signTransaction(await priya.signTransaction(await priya.createDisableGuardTx()));
check((await revertName(stale)) === "NotApproved", "an immediate setGuard(0) is refused again (no stale timer)");

console.log(`\nAll Phase 3 checks passed. Safe nonce is now ${await nonce()}.`);
