// Phase 1: create the 2-of-3 test Safe on the LOCAL Base Sepolia fork and fund it.
// Usage: npx tsx create-safe.ts <MockUSDC address>
import Safe from "@safe-global/protocol-kit";
import { getAddress, parseEther, type Address, type Hex } from "viem";
import {
  assertLocalBaseSepoliaFork, publicClient, walletFor, WHO, SAFE, SLOT, RPC_URL,
  readAddressSlot, saveDeployments, usdcAbi, safeAbi, fmtUsdc, check,
} from "./lib/common.js";

const usdcArg = process.argv[2];
if (!usdcArg) throw new Error("usage: tsx create-safe.ts <MockUSDC address>");
const USDC = getAddress(usdcArg);

await assertLocalBaseSepoliaFork();
const owners = [WHO.priya.address, WHO.arjun.address, WHO.meera.address];
console.log("Owners: Priya", WHO.priya.address, "| Arjun", WHO.arjun.address, "| Meera", WHO.meera.address);

// 1) Predict the Safe's address (deterministic) and deploy it through the official SafeProxyFactory.
const kit = await Safe.init({
  provider: RPC_URL,
  signer: WHO.deployer.privateKey,
  predictedSafe: {
    safeAccountConfig: { owners, threshold: 2, fallbackHandler: SAFE.fallbackHandler },
    safeDeploymentConfig: { safeVersion: "1.4.1", saltNonce: "0" },
  },
});
const safeAddress = getAddress(await kit.getAddress());
console.log("\n[1] Safe address:", safeAddress);

if (await kit.isSafeDeployed()) {
  console.log("    already deployed on this fork; reusing it");
} else {
  const deployTx = await kit.createSafeDeploymentTransaction();
  check(getAddress(deployTx.to) === SAFE.proxyFactory, "deployment goes through the official SafeProxyFactory v1.4.1");
  const hash = await walletFor(WHO.deployer).sendTransaction({
    to: deployTx.to as Address, data: deployTx.data as Hex, value: BigInt(deployTx.value),
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  check(receipt.status === "success", `Safe deployed (tx ${hash})`);
}

// 2) Verify on-chain what was actually created (don't trust the SDK's word for it).
console.log("\n[2] On-chain verification");
const code = await publicClient.getCode({ address: safeAddress });
check(!!code && code.length > 2, "Safe has contract code");
check((await readAddressSlot(safeAddress, SLOT.singleton)) === SAFE.safeL2, "slot 0 (singleton) = SafeL2 v1.4.1");
const version = await publicClient.readContract({ address: safeAddress, abi: safeAbi, functionName: "VERSION" });
check(version === "1.4.1", `VERSION() = "${version}"`);
const live = await Safe.init({ provider: RPC_URL, signer: WHO.priya.privateKey, safeAddress });
const onchainOwners = (await live.getOwners()).map((a) => getAddress(a));
check(onchainOwners.length === 3 && owners.every((o) => onchainOwners.includes(o)), "owners = Priya, Arjun, Meera");
check((await live.getThreshold()) === 2, "threshold = 2 (2-of-3)");
check((await readAddressSlot(safeAddress, SLOT.fallbackHandler)) === SAFE.fallbackHandler, "fallback handler = CompatibilityFallbackHandler v1.4.1");
check((await readAddressSlot(safeAddress, SLOT.guard)) === getAddress("0x0000000000000000000000000000000000000000"), "no guard yet (expected in Phase 1)");

// 3) Fund it: 1,000,000 mUSDC + 10 fake ETH (only top up what's missing, so re-runs are safe).
console.log("\n[3] Funding");
const deployer = walletFor(WHO.deployer);
const target = 1_000_000n * 1_000_000n;
const have = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [safeAddress] });
if (have < target) {
  const h = await deployer.writeContract({ address: USDC, abi: usdcAbi, functionName: "mint", args: [safeAddress, target - have] });
  check((await publicClient.waitForTransactionReceipt({ hash: h })).status === "success", "minted mUSDC to the Safe");
}
const ethHave = await publicClient.getBalance({ address: safeAddress });
if (ethHave < parseEther("10")) {
  const h = await deployer.sendTransaction({ to: safeAddress, value: parseEther("10") - ethHave });
  check((await publicClient.waitForTransactionReceipt({ hash: h })).status === "success", "sent fake ETH to the Safe");
}
const usdcBal = await publicClient.readContract({ address: USDC, abi: usdcAbi, functionName: "balanceOf", args: [safeAddress] });
const ethBal = await publicClient.getBalance({ address: safeAddress });
check(usdcBal >= target, `Safe holds ${fmtUsdc(usdcBal)}`);
check(ethBal >= parseEther("10"), `Safe holds ${Number(ethBal) / 1e18} ETH (fake)`);

saveDeployments({
  forkBlock: process.env.FORK_BLOCK_NUMBER ?? "?",
  usdc: USDC, safe: safeAddress, owners, threshold: 2,
});
console.log("\nSaved deployments/local.json");
