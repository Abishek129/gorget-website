// Phase 1 checks (spec section 10): 2-sig payment works; 1-sig fails; owner swap works.
import Safe from "@safe-global/protocol-kit";
import { encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import {
  assertLocalBaseSepoliaFork, publicClient, WHO, RPC_URL, loadDeployments,
  usdcAbi, safeAbi, fmtUsdc, check, ok,
} from "./lib/common.js";

await assertLocalBaseSepoliaFork();
const { safe: safeAddress, usdc } = loadDeployments();
const kitFor = (pk: string) => Safe.init({ provider: RPC_URL, signer: pk, safeAddress });
const priya = await kitFor(WHO.priya.privateKey);
const arjun = await kitFor(WHO.arjun.privateKey);
const usdcBal = (a: Address) => publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "balanceOf", args: [a] });

async function waitOk(result: { hash: string }, what: string) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash: result.hash as Hex });
  check(receipt.status === "success", `${what} executed on-chain (tx ${result.hash.slice(0, 10)}…)`);
}

// (a) Priya + Arjun sign a 100 mUSDC payment to the designer → executes.
console.log("\n(a) 2 of 3 owners sign a payment of 100 mUSDC to the designer");
const amount = 100n * 1_000_000n;
const payData = encodeFunctionData({ abi: usdcAbi, functionName: "transfer", args: [WHO.designer.address, amount] });
const beforeSafe = await usdcBal(safeAddress), beforeDesigner = await usdcBal(WHO.designer.address);
let tx = await priya.createTransaction({ transactions: [{ to: usdc, value: "0", data: payData }] });
tx = await priya.signTransaction(tx);
tx = await arjun.signTransaction(tx);
check(tx.signatures.size === 2, "2 signatures collected (Priya, Arjun)");
await waitOk(await arjun.executeTransaction(tx), "payment");
check((await usdcBal(safeAddress)) === beforeSafe - amount, `Safe balance down by ${fmtUsdc(amount)}`);
check((await usdcBal(WHO.designer.address)) === beforeDesigner + amount, `designer received ${fmtUsdc(amount)}`);

// (b) Priya alone → must fail. Check both the SDK and the Safe contract itself.
console.log("\n(b) Only 1 owner (Priya) signs → must be refused");
let single = await priya.createTransaction({ transactions: [{ to: usdc, value: "0", data: payData }] });
single = await priya.signTransaction(single);
try {
  await priya.executeTransaction(single);
  throw new Error("CHECK FAILED: 1-signature payment was accepted by the SDK");
} catch (e) {
  const msg = (e as Error).message;
  if (msg.startsWith("CHECK FAILED")) throw e;
  ok(`SDK refused: "${msg.split("\n")[0]}"`);
}
// Bypass the SDK and ask the Safe contract directly (eth_call, nothing is sent).
const d = single.data;
try {
  await publicClient.simulateContract({
    address: safeAddress, abi: safeAbi, functionName: "execTransaction", account: WHO.priya.address,
    args: [d.to as Address, BigInt(d.value), d.data as Hex, d.operation, BigInt(d.safeTxGas), BigInt(d.baseGas),
      BigInt(d.gasPrice), (d.gasToken || zeroAddress) as Address, (d.refundReceiver || zeroAddress) as Address,
      single.encodedSignatures() as Hex],
  });
  throw new Error("CHECK FAILED: Safe contract accepted a 1-signature transaction");
} catch (e) {
  const msg = (e as Error).message;
  if (msg.startsWith("CHECK FAILED")) throw e;
  check(msg.includes("GS020"), "Safe contract itself refused with GS020 (\"signatures data too short\")");
}

// (c) Priya + Arjun swap Meera for Dev, then swap back.
async function swap(oldOwner: Address, newOwner: Address, label: string) {
  let s = await priya.createSwapOwnerTx({ oldOwnerAddress: oldOwner, newOwnerAddress: newOwner });
  s = await priya.signTransaction(s);
  s = await arjun.signTransaction(s);
  await waitOk(await arjun.executeTransaction(s), label);
  return (await priya.getOwners()).map((a) => getAddress(a));
}
console.log("\n(c) Owner swap: Meera → Dev, then back");
let owners = await swap(WHO.meera.address, WHO.dev.address, "swap Meera → Dev");
check(owners.includes(WHO.dev.address) && !owners.includes(WHO.meera.address), "owners are now Priya, Arjun, Dev");
check((await priya.getThreshold()) === 2, "threshold still 2");
owners = await swap(WHO.dev.address, WHO.meera.address, "swap Dev → Meera");
check(owners.includes(WHO.meera.address) && !owners.includes(WHO.dev.address), "owners restored: Priya, Arjun, Meera");

const nonce = await publicClient.readContract({ address: safeAddress, abi: safeAbi, functionName: "nonce" });
console.log(`\nAll Phase 1 checks passed. Safe nonce is now ${nonce} (3 executed transactions).`);
