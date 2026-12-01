// Test harness: two throw-away local chains.
//   real (port 8645): Anvil fork of Base Sepolia at FORK_BLOCK_NUMBER, holding our Safe + guard.
//   sim  (port 8646): Anvil fork of `real`, used only by the Simulator.
// Uses Anvil's built-in unlocked dev accounts (local only; their keys are public).
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  BaseError, ContractFunctionRevertedError, concat, encodeDeployData, encodeFunctionData, getAddress, keccak256, pad, parseAbi, parseEther, toHex,
  zeroAddress, type Abi, type Address, type Hex, type PublicClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { makeChains, assertChains, rpc, type Chains } from "../../src/chain.js";
import { readSafeConfig, safeTxHash, SAFE_L2, type SafeTx } from "../../src/safe.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..", "..", "..");
loadEnv({ path: join(REPO, ".env"), quiet: true });

const BIN = join(homedir(), ".foundry", "bin");
const exe = (n: string) => join(BIN, process.platform === "win32" ? `${n}.exe` : n);
const PROXY_FACTORY = getAddress("0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67");
const FALLBACK_HANDLER = getAddress("0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99");

export const REAL_PORT = 8645, SIM_PORT = 8646;

export const safeAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "function approveHash(bytes32 hashToApprove)",
  "function setGuard(address guard)",
  "function changeThreshold(uint256 threshold)",
  "function addOwnerWithThreshold(address owner, uint256 _threshold)",
  "function enableModule(address module)",
]);
const factoryAbi = parseAbi(["function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns (address)"]);
export const erc20Abi = parseAbi([
  "function transfer(address to,uint256 amount) returns (bool)",
  "function approve(address spender,uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function mint(address to,uint256 amount)",
]);
const guardAbi = parseAbi([
  "function approve(bytes32 safeTxHash,uint64 expiry)",
  "error NotApprover()", "error NotSafe()", "error NotApproved()", "error ApprovalExpired()", "error BadExpiry()",
]);

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(REPO, "contracts", "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

async function waitForRpc(c: PublicClient, what: string) {
  for (let i = 0; i < 120; i++) {
    try { await c.getChainId(); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error(`${what} did not start`);
}

export type Localnet = {
  chains: Chains;
  accounts: { deployer: Address; owners: Address[]; approver: Address; designer: Address; payroll: Address; attacker: Address };
  safe: Address; usdc: Address; guard: Address; slotWriter: Address; drainImpl: Address;
  safeDeployBlock: bigint;
  approverKey: Hex;   // Anvil dev account 4 (public test key, local only)
  realUrl: string; simUrl: string;
  /** Owners (2 of 3) execute `tx` on the real chain WITHOUT writing any Gorget approval. Never throws on revert. */
  ownersExecute(tx: SafeTx): Promise<{ status: "success" | "reverted"; reason: string | null; txHash: Hex }>;
  send(from: Address, to: Address, data: Hex, value?: bigint): Promise<Hex>;
  execReal(to: Address, data: Hex, operation?: 0 | 1, value?: bigint): Promise<void>;
  txOf(to: Address, data: Hex, operation?: 0 | 1, value?: bigint): Promise<SafeTx>;
  stop(): void;
};

export async function startLocalnet(): Promise<Localnet> {
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL, forkBlock = process.env.FORK_BLOCK_NUMBER;
  if (!rpcUrl || !forkBlock) throw new Error("BASE_SEPOLIA_RPC_URL / FORK_BLOCK_NUMBER missing from .env");
  execFileSync(exe("forge"), ["build", "--quiet"], { cwd: join(REPO, "contracts"), stdio: "inherit" });

  const procs: ChildProcess[] = [];
  const stop = () => { for (const p of procs) if (p.exitCode === null) p.kill(); };
  process.once("exit", stop); // never leave local chains running behind a crashed or killed process
  const realUrl = `http://127.0.0.1:${REAL_PORT}`, simUrl = `http://127.0.0.1:${SIM_PORT}`;
  try {
    procs.push(spawn(exe("anvil"), ["--fork-url", rpcUrl, "--fork-block-number", forkBlock, "--port", String(REAL_PORT), "--silent"], { stdio: "ignore" }));
    const chains = makeChains(realUrl, simUrl);
    const real = chains.real;
    await waitForRpc(real, "real anvil");

    const accts = (await rpc<Address[]>(real, "eth_accounts")).map((a) => getAddress(a));
    const [deployer, o1, o2, o3, approver, , , designer] = accts as [Address, Address, Address, Address, Address, Address, Address, Address];
    // Fresh addresses nobody controls on this fork, derived from a label.
    const label = (l: string) => getAddress(keccak256(toHex(`gorget-test:${l}`)).slice(0, 42));
    const payroll = label("payroll"), attacker = label("attacker");

    const send = async (from: Address, to: Address | null, data: Hex, value = 0n): Promise<Hex> => {
      const hash = await rpc<Hex>(real, "eth_sendTransaction", [{ from, ...(to ? { to } : {}), data, value: toHex(value), gas: toHex(15_000_000n) }]);
      const r = await real.waitForTransactionReceipt({ hash, pollingInterval: 20 });
      if (r.status !== "success") throw new Error(`setup tx failed: ${hash}`);
      return (r.contractAddress ?? hash) as Hex;
    };
    const deploy = async (file: string, name: string, args: unknown[] = []) => {
      const a = artifact(file, name);
      return getAddress(await send(deployer, null, encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args })));
    };

    // Token, Safe (real factory + SafeL2 v1.4.1), funding.
    const usdc = await deploy("MockUSDC.sol", "MockUSDC", [deployer]);
    const owners = [o1, o2, o3];
    const init = encodeFunctionData({ abi: safeAbi, functionName: "setup", args: [owners, 2n, zeroAddress, "0x", FALLBACK_HANDLER, zeroAddress, 0n, zeroAddress] });
    const createData = encodeFunctionData({ abi: factoryAbi, functionName: "createProxyWithNonce", args: [SAFE_L2, init, 0n] });
    const ret = await real.call({ account: deployer, to: PROXY_FACTORY, data: createData });
    const safe = getAddress(`0x${ret.data!.slice(-40)}`);
    const safeDeployBlock = (await real.getBlockNumber()) + 1n; // Anvil mines each tx in its own block
    await send(deployer, PROXY_FACTORY, createData);
    await send(deployer, usdc, encodeFunctionData({ abi: erc20Abi, functionName: "mint", args: [safe, 1_000_000n * 10n ** 6n] }));
    await send(deployer, safe, "0x", parseEther("10"));

    const sortedOwners = [o1, o2].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    const txOf = async (to: Address, data: Hex, operation: 0 | 1 = 0, value = 0n): Promise<SafeTx> => ({
      to, value, data, operation, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress,
      nonce: (await readSafeConfig(real, safe)).nonce,
    });
    /** Execute a Safe tx on the REAL chain: Gorget approval (if guard attached) + 2 owners via approveHash/v=1. */
    const execReal = async (to: Address, data: Hex, operation: 0 | 1 = 0, value = 0n) => {
      const tx = await txOf(to, data, operation, value);
      const h = safeTxHash(safe, tx);
      const cfg = await readSafeConfig(real, safe);
      if (cfg.guard !== zeroAddress) {
        const now = (await real.getBlock()).timestamp;
        await send(approver, cfg.guard, encodeFunctionData({ abi: guardAbi, functionName: "approve", args: [h, now + 300n] }));
      }
      await send(sortedOwners[1]!, safe, encodeFunctionData({ abi: safeAbi, functionName: "approveHash", args: [h] }));
      const sigs = concat(sortedOwners.map((o) => concat([pad(o, { size: 32 }), pad("0x0", { size: 32 }), "0x01"])));
      await send(sortedOwners[0]!, safe, encodeFunctionData({
        abi: safeAbi, functionName: "execTransaction",
        args: [tx.to, tx.value, tx.data, tx.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, sigs],
      }));
    };

    const ownersExecute = async (tx: SafeTx) => {
      const h = safeTxHash(safe, tx);
      await send(sortedOwners[1]!, safe, encodeFunctionData({ abi: safeAbi, functionName: "approveHash", args: [h] }));
      const sigs = concat(sortedOwners.map((o) => concat([pad(o, { size: 32 }), pad("0x0", { size: 32 }), "0x01"])));
      const data = encodeFunctionData({
        abi: safeAbi, functionName: "execTransaction",
        args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, sigs],
      });
      let reason: string | null = null;
      try {
        await real.simulateContract({
          account: sortedOwners[0]!, address: safe, abi: [...safeAbi, ...guardAbi], functionName: "execTransaction",
          args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, sigs],
        });
      } catch (e) {
        const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
        reason = r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? r.reason ?? "reverted") : "reverted";
      }
      const txHash = await rpc<Hex>(real, "eth_sendTransaction", [{ from: sortedOwners[0]!, to: safe, data, gas: toHex(2_000_000n) }]);
      const r = await real.waitForTransactionReceipt({ hash: txHash, pollingInterval: 20 });
      return { status: r.status, reason: r.status === "success" ? null : reason, txHash };
    };

    // Guard: deployed and attached (2 owners sign setGuard).
    const guard = await deploy("GorgetGuard.sol", "GorgetGuard", [safe, approver, 600n, 3600n]);
    await execReal(safe, encodeFunctionData({ abi: safeAbi, functionName: "setGuard", args: [guard] }));
    if ((await readSafeConfig(real, safe)).guard !== guard) throw new Error("guard not attached");

    // Our own Bybit-style attacker contracts (local only).
    const slotWriter = await deploy("AttackerSlotWriter.sol", "AttackerSlotWriter");
    const drainImpl = await deploy("DrainImpl.sol", "DrainImpl");

    // Simulation fork of the real chain.
    procs.push(spawn(exe("anvil"), ["--fork-url", realUrl, "--no-storage-caching", "--port", String(SIM_PORT), "--silent"], { stdio: "ignore" }));
    await waitForRpc(chains.sim, "sim anvil");
    await assertChains(chains);

    return {
      chains, safe, usdc, guard, slotWriter, drainImpl, safeDeployBlock, ownersExecute, realUrl, simUrl,
      approverKey: toHex(mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 4 }).getHdKey().privateKey!),
      accounts: { deployer, owners, approver, designer, payroll, attacker },
      send: (f, t, d, v) => send(f, t, d, v), execReal, txOf, stop,
    };
  } catch (e) {
    stop();
    throw e;
  }
}
