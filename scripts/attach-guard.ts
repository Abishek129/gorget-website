// Phase 3: owners attach GorgetGuard to the test Safe (LOCAL Base Sepolia fork only).
// Usage: npx tsx attach-guard.ts <GorgetGuard address>
import Safe from "@safe-global/protocol-kit";
import { getAddress, type Hex } from "viem";
import {
  assertLocalBaseSepoliaFork, publicClient, WHO, SLOT, RPC_URL, loadDeployments, saveDeployments,
  readAddressSlot, guardAbi, check,
} from "./lib/common.js";

const guardArg = process.argv[2];
if (!guardArg) throw new Error("usage: tsx attach-guard.ts <GorgetGuard address>");
const guard = getAddress(guardArg);

await assertLocalBaseSepoliaFork();
const dep = loadDeployments();
const read = <T>(functionName: "safe" | "approver" | "removalDelay" | "maxTtl") =>
  publicClient.readContract({ address: guard, abi: guardAbi, functionName }) as Promise<T>;

console.log("\n[1] Check the guard before trusting it with the Safe");
const code = await publicClient.getCode({ address: guard });
check(!!code && code.length > 2, "guard has contract code");
check(getAddress(await read<string>("safe")) === dep.safe, "guard.safe() is our Safe");
check(getAddress(await read<string>("approver")) === WHO.approver.address, "guard.approver() is the Gorget approver (account 4)");
const delay = Number(await read<bigint>("removalDelay"));
check(delay === 600, "emergency-exit delay is 600 s (prototype)");
const maxTtl = Number(await read<bigint>("maxTtl"));
check(maxTtl === 3600, "max approval lifetime is 3600 s");

console.log("\n[2] Priya + Arjun sign setGuard(guard)");
const priya = await Safe.init({ provider: RPC_URL, signer: WHO.priya.privateKey, safeAddress: dep.safe });
const arjun = await Safe.init({ provider: RPC_URL, signer: WHO.arjun.privateKey, safeAddress: dep.safe });
let tx = await priya.createEnableGuardTx(guard);
tx = await priya.signTransaction(tx);
tx = await arjun.signTransaction(tx);
const res = await arjun.executeTransaction(tx);
const receipt = await publicClient.waitForTransactionReceipt({ hash: res.hash as Hex });
check(receipt.status === "success", `setGuard executed (tx ${res.hash.slice(0, 10)}…)`);
check((await readAddressSlot(dep.safe, SLOT.guard)) === guard, "Safe's guard storage slot now holds GorgetGuard");

saveDeployments({ ...dep, guard, guardApprover: WHO.approver.address, guardRemovalDelay: delay, guardMaxTtl: maxTtl });
console.log("\nGuard attached. Saved deployments/local.json");
