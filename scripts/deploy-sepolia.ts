// Phase 7 / Step 17: deploy the Gorget demo to PUBLIC Base Sepolia (test money only), using the fresh keys in .env.
//   GORGET_PUBLIC_TESTNET=yes npx tsx deploy-sepolia.ts
// Rehearsal on a local Anvil fork first: DEPLOY_RPC_URL=http://127.0.0.1:8555 GORGET_PUBLIC_TESTNET=yes npx tsx deploy-sepolia.ts
// Safe to re-run: anything already deployed (code at the recorded address) is reused, not deployed again.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  concat, createPublicClient, createWalletClient, encodeDeployData, encodeFunctionData, formatEther, getAddress,
  hashTypedData, http, keccak256, parseAbi, parseEther, toHex, zeroAddress, type Abi, type Address, type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { REPO_ROOT, SAFE, SLOT } from "./lib/common.js";

// ---------------------------------------------------------------- safety gates (fail closed)
if (process.env.GORGET_PUBLIC_TESTNET !== "yes") throw new Error("Refusing: set GORGET_PUBLIC_TESTNET=yes to deploy to Base Sepolia.");
const rpcUrl = process.env.DEPLOY_RPC_URL ?? process.env.BASE_SEPOLIA_RPC_URL;
if (!rpcUrl) throw new Error("BASE_SEPOLIA_RPC_URL missing");
const pc = createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(rpcUrl, { retryCount: 3, retryDelay: 500 }) });
const chainId = await pc.getChainId();
if (chainId === 8453) throw new Error("Refusing: this is Base MAINNET (8453). Gorget's demo never touches mainnet.");
if (chainId !== 84532) throw new Error(`Refusing: chain id ${chainId}, expected Base Sepolia 84532.`);
const rehearsal = await pc.request({ method: "anvil_nodeInfo" as never }).then(() => true, () => false);
const label = rehearsal ? "REHEARSAL on a local Anvil fork (nothing public)" : "PUBLIC Base Sepolia";
const outFile = resolve(REPO_ROOT, "deployments", rehearsal ? "rehearsal.json" : "base-sepolia.json");

const key = (n: string): PrivateKeyAccount => {
  const v = process.env[n];
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${n} missing or invalid in .env (run new-sepolia-keys.ts)`);
  return privateKeyToAccount(v as Hex);
};
const K = {
  deployer: key("DEPLOYER_PRIVATE_KEY"), owner1: key("OWNER1_PRIVATE_KEY"), owner2: key("OWNER2_PRIVATE_KEY"), owner3: key("OWNER3_PRIVATE_KEY"),
  approver: key("APPROVER_PRIVATE_KEY"), cosigner: key("GORGET_COSIGNER_PRIVATE_KEY"), agent: key("AGENT_PRIVATE_KEY"), facilitator: key("FACILITATOR_PRIVATE_KEY"),
};
const wallet = (a: PrivateKeyAccount) => createWalletClient({ chain: baseSepolia, account: a, transport: http(rpcUrl) });
// Real Base Sepolia gas (29 Nov 2026): base fee 0.005 gwei + priority 0.001 gwei, so one demo tx (~150k gas) ≈ 0.0000017 ETH.
// 0.0002 ETH each ≈ 120 demo transactions per account; top up later if needed.
const GAS_MONEY = { owner1: parseEther("0.0002"), approver: parseEther("0.0002"), facilitator: parseEther("0.0002") };

console.log(`\nGorget deploy: ${label}\n  RPC chain id ${chainId}, deployer ${K.deployer.address}`);
const deployerBal = await pc.getBalance({ address: K.deployer.address });
console.log(`  deployer balance: ${formatEther(deployerBal)} ETH`);
// Whole deploy ≈ 0.000033 ETH at real prices + 0.0006 gas money; require margin so it can't stop half-way.
if (deployerBal < parseEther("0.0008")) throw new Error("Deployer needs at least 0.0008 test ETH (faucet: 0.0001 per click). Nothing was sent.");

// ---------------------------------------------------------------- helpers
type Rec = Record<string, unknown> & { chainId: number; network: string };
const rec: Rec = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : { chainId, network: "base-sepolia" };
const save = () => { mkdirSync(resolve(REPO_ROOT, "deployments"), { recursive: true }); writeFileSync(outFile, JSON.stringify(rec, null, 2) + "\n"); };
const hasCode = async (a: unknown) => typeof a === "string" && ((await pc.getCode({ address: a as Address })) ?? "0x") !== "0x";
async function mined(hash: Hex, what: string) {
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 500 });
  if (r.status !== "success") throw new Error(`${what} failed (tx ${hash})`);
  console.log(`  ✓ ${what}  tx ${hash}`);
  return r;
}
function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(resolve(REPO_ROOT, "contracts", "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}
async function deployOnce(id: string, file: string, name: string, args: unknown[] = []): Promise<Address> {
  if (await hasCode(rec[id])) { console.log(`  = ${id} already deployed at ${rec[id]}`); return rec[id] as Address; }
  const a = artifact(file, name);
  const hash = await wallet(K.deployer).sendTransaction({ data: encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args }) });
  const r = await mined(hash, `deploy ${id}`);
  rec[id] = getAddress(r.contractAddress!);
  save();
  return rec[id] as Address;
}

const safeAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
  "function nonce() view returns (uint256)", "function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])",
  "function setGuard(address guard)",
]);
const factoryAbi = parseAbi(["function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns (address)"]);
const SAFE_TX_TYPES = { SafeTx: [
  { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }, { name: "operation", type: "uint8" },
  { name: "safeTxGas", type: "uint256" }, { name: "baseGas", type: "uint256" }, { name: "gasPrice", type: "uint256" },
  { name: "gasToken", type: "address" }, { name: "refundReceiver", type: "address" }, { name: "nonce", type: "uint256" },
] } as const;

// ---------------------------------------------------------------- 1. contracts that don't depend on the Safe
await import("node:child_process").then(({ execFileSync }) => {
  const forge = resolve(process.env.USERPROFILE ?? process.env.HOME ?? "", ".foundry", "bin", process.platform === "win32" ? "forge.exe" : "forge");
  execFileSync(forge, ["build", "--quiet"], { cwd: resolve(REPO_ROOT, "contracts"), stdio: "inherit" });
});
console.log("\n[1] Token and test attacker contracts");
const usdc = await deployOnce("mockUsdc", "MockUSDC.sol", "MockUSDC", [K.deployer.address]);
const slotWriter = await deployOnce("attackerSlotWriter", "AttackerSlotWriter.sol", "AttackerSlotWriter");
const drainImpl = await deployOnce("drainImpl", "DrainImpl.sol", "DrainImpl");

// ---------------------------------------------------------------- 2. the 2-of-3 Safe (official factory + SafeL2 v1.4.1)
console.log("\n[2] 2-of-3 Safe");
const owners = [K.owner1.address, K.owner2.address, K.owner3.address];
let safe: Address;
if (await hasCode(rec.safe)) {
  safe = rec.safe as Address;
  console.log(`  = safe already deployed at ${safe}`);
} else {
  const init = encodeFunctionData({ abi: safeAbi, functionName: "setup", args: [owners, 2n, zeroAddress, "0x", SAFE.fallbackHandler, zeroAddress, 0n, zeroAddress] });
  const salt = BigInt(keccak256(toHex(`gorget-demo-v1:${K.deployer.address}`)));
  const data = encodeFunctionData({ abi: factoryAbi, functionName: "createProxyWithNonce", args: [SAFE.safeL2, init, salt] });
  const predicted = getAddress(`0x${(await pc.call({ account: K.deployer.address, to: SAFE.proxyFactory, data })).data!.slice(-40)}`);
  const r = await mined(await wallet(K.deployer).sendTransaction({ to: SAFE.proxyFactory, data }), "create Safe via official SafeProxyFactory v1.4.1");
  safe = predicted;
  rec.safe = safe; rec.safeDeployBlock = r.blockNumber.toString(); rec.owners = owners; rec.threshold = 2;
  save();
}

// ---------------------------------------------------------------- 3. guard + agent wallet (both bound to this Safe)
console.log("\n[3] GorgetGuard and the AI-agent wallet");
const guard = await deployOnce("guard", "GorgetGuard.sol", "GorgetGuard", [safe, K.approver.address, 600n, 3600n]);
const agentWallet = await deployOnce("agentWallet", "GorgetAgentWallet.sol", "GorgetAgentWallet", [K.agent.address, K.cosigner.address, safe]);

// ---------------------------------------------------------------- 4. gas money for the accounts that send transactions
console.log("\n[4] Gas money (from the deployer)");
for (const [who, amount] of Object.entries(GAS_MONEY) as [keyof typeof GAS_MONEY, bigint][]) {
  const addr = K[who].address;
  if ((await pc.getBalance({ address: addr })) >= amount / 2n) { console.log(`  = ${who} already has gas money`); continue; }
  await mined(await wallet(K.deployer).sendTransaction({ to: addr, value: amount }), `send ${formatEther(amount)} ETH to ${who}`);
}

// ---------------------------------------------------------------- 5. owners attach the guard (2 real EIP-712 signatures)
console.log("\n[5] Owners attach the guard");
const word = async (slot: Hex) => getAddress(`0x${((await pc.getStorageAt({ address: safe, slot })) ?? "0x").slice(-40).padStart(40, "0")}`);
if ((await word(SLOT.guard)) === getAddress(guard)) {
  console.log("  = guard already attached");
} else {
  const nonce = await pc.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });
  const data = encodeFunctionData({ abi: safeAbi, functionName: "setGuard", args: [guard] });
  const message = { to: safe, value: 0n, data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce };
  const domain = { chainId: 84532, verifyingContract: safe } as const;
  const local = hashTypedData({ domain, types: SAFE_TX_TYPES, primaryType: "SafeTx", message });
  const onchain = await pc.readContract({ address: safe, abi: safeAbi, functionName: "getTransactionHash", args: [safe, 0n, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, nonce] });
  if (local !== onchain) throw new Error("safeTxHash mismatch; refusing to sign");
  const signers = [K.owner1, K.owner2].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)); // ascending (GS026)
  const sigs = concat(await Promise.all(signers.map((s) => s.signTypedData({ domain, types: SAFE_TX_TYPES, primaryType: "SafeTx", message }))));
  await mined(await wallet(K.owner1).writeContract({ address: safe, abi: safeAbi, functionName: "execTransaction", args: [safe, 0n, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, sigs] }), "owners sign + execute setGuard(guard)");
}

// ---------------------------------------------------------------- 6. treasury funds (test token we own)
console.log("\n[6] Fund the Safe with 1,000,000 MockUSDC");
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function mint(address,uint256)", "function owner() view returns (address)"]);
const target = 1_000_000n * 10n ** 6n;
const have = await pc.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [safe] });
if (have >= target) console.log("  = already funded");
else await mined(await wallet(K.deployer).writeContract({ address: usdc, abi: erc20, functionName: "mint", args: [safe, target - have] }), "mint MockUSDC to the Safe");

// ---------------------------------------------------------------- 6b. Circle test USDC (x402), relayed from the deployer
// The Circle faucet sends to the deployer (a normal address); forward 10 USDC to the agent wallet, the rest to the Safe.
console.log("\n[6b] Circle test USDC for the agent wallet and the Safe");
const CIRCLE_USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e"); // Circle's docs + verified on-chain (Step 14)
const erc20t = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"]);
const cBal = (a: Address) => pc.readContract({ address: CIRCLE_USDC, abi: erc20t, functionName: "balanceOf", args: [a] });
const forAgent = 10n * 10n ** 6n;
if ((await cBal(agentWallet)) === 0n) {
  if ((await cBal(K.deployer.address)) < forAgent) {
    console.log("  ! deployer has < 10 Circle USDC: use faucet.circle.com (Base Sepolia) to the DEPLOYER address, then re-run");
  } else {
    await mined(await wallet(K.deployer).writeContract({ address: CIRCLE_USDC, abi: erc20t, functionName: "transfer", args: [agentWallet, forAgent] }), "send 10 Circle USDC to the agent wallet");
  }
} else console.log("  = agent wallet already has Circle USDC");
const rest = await cBal(K.deployer.address);
if (rest > 0n && (await cBal(agentWallet)) > 0n) {
  await mined(await wallet(K.deployer).writeContract({ address: CIRCLE_USDC, abi: erc20t, functionName: "transfer", args: [safe, rest] }), `send the remaining ${Number(rest) / 1e6} Circle USDC to the Safe (for top-up demos)`);
}

// ---------------------------------------------------------------- 7. verify everything from the chain (don't trust the steps above)
console.log("\n[7] On-chain verification");
const check = (c: boolean, m: string) => { if (!c) throw new Error(`CHECK FAILED: ${m}`); console.log(`  ✓ ${m}`); };
for (const [n, a] of Object.entries({ usdc, slotWriter, drainImpl, safe, guard, agentWallet })) check(await hasCode(a), `${n} has code at ${a}`);
check((await word(SLOT.singleton)) === SAFE.safeL2, "Safe slot 0 = SafeL2 v1.4.1");
check((await word(SLOT.fallbackHandler)) === SAFE.fallbackHandler, "fallback handler = CompatibilityFallbackHandler v1.4.1");
check((await word(SLOT.guard)) === getAddress(guard), "Safe's guard = GorgetGuard");
check(Number(await pc.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" })) === 2, "threshold = 2");
const onchainOwners = (await pc.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" })).map((a) => getAddress(a));
check(onchainOwners.length === 3 && owners.every((o) => onchainOwners.includes(o)), "owners = the 3 fresh owner keys");
const g = parseAbi(["function safe() view returns (address)", "function approver() view returns (address)", "function removalDelay() view returns (uint64)", "function maxTtl() view returns (uint64)", "function removalReadyAt() view returns (uint64)"]);
check(getAddress(await pc.readContract({ address: guard, abi: g, functionName: "safe" })) === safe, "guard.safe() = Safe");
check(getAddress(await pc.readContract({ address: guard, abi: g, functionName: "approver" })) === K.approver.address, "guard.approver() = fresh approver key");
check((await pc.readContract({ address: guard, abi: g, functionName: "removalReadyAt" })) === 0n, "no guard removal scheduled");
const w = parseAbi(["function agentSigner() view returns (address)", "function gorgetSigner() view returns (address)", "function safe() view returns (address)"]);
check(getAddress(await pc.readContract({ address: agentWallet, abi: w, functionName: "agentSigner" })) === K.agent.address, "agent wallet: agentSigner = fresh agent key");
check(getAddress(await pc.readContract({ address: agentWallet, abi: w, functionName: "gorgetSigner" })) === K.cosigner.address, "agent wallet: gorgetSigner = fresh co-signer key");
check(getAddress(await pc.readContract({ address: agentWallet, abi: w, functionName: "safe" })) === safe, "agent wallet: safe = Safe");
check((await pc.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [safe] })) >= target, "Safe holds 1,000,000 MockUSDC");
const agentUsdc = await cBal(agentWallet);
if (agentUsdc > 0n) console.log(`  ✓ agent wallet holds ${Number(agentUsdc) / 1e6} Circle USDC`);
else console.log("  ! agent wallet has no Circle USDC yet (agent demos need it; see step 6b)");

Object.assign(rec, {
  mockUsdc: usdc, attackerSlotWriter: slotWriter, drainImpl, guard, agentWallet, approver: K.approver.address,
  cosigner: K.cosigner.address, agent: K.agent.address, facilitator: K.facilitator.address, updatedAt: new Date().toISOString(),
});
save();
console.log(`\nSaved ${outFile.replace(REPO_ROOT, ".")} (public addresses only).`);
if (!rehearsal) {
  console.log("Explorer:");
  for (const [n, a] of Object.entries({ safe, guard, agentWallet, mockUsdc: usdc })) console.log(`  ${n.padEnd(12)} https://sepolia.basescan.org/address/${a}`);
}
