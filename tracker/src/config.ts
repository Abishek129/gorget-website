// Tracker configuration (Step 37). Every address and hash below was looked up and verified on 11 Dec 2026, never typed
// from memory:
//  - Safe singletons, batching contracts and factories: safe-global/safe-deployments (main) for chain 8453, plus
//    `cast code` on Base mainnet.
//  - Event topics and function selectors: `cast keccak` / `cast sig` of signatures copied from the Safe source
//    (safe-smart-account tags v1.3.0, v1.4.1, v1.5.0) and Uniswap/permit2 (main).
//  - Safe proxy code hashes: code of real Base Safes whose creation (Safe Transaction Service /creation) came from an
//    official SafeProxyFactory (v1.3.0 eip155 0xC228…10BC, v1.5.0 0x14F2…5e7b).
//  - Permit2: address from Uniswap/permit2 test/utils/DeployPermit2.sol; code present on Base.
import type { Address, Hex } from "viem";
import { join } from "node:path";

// Optional local secrets (tracker/.env, git-ignored): ALCHEMY_API_KEY. Loaded here, before any value below reads
// process.env. Missing file = free endpoints only.
try { process.loadEnvFile(join(import.meta.dirname, "..", ".env")); } catch { /* no .env */ }
const alchemyKey = process.env.ALCHEMY_API_KEY;

export type Endpoint = { url: string; batchSize: number; minGapMs: number };

export type ChainConfig = {
  key: string; // used in file names and incidents ("base")
  chainId: number;
  name: string;
  logRpc: Endpoint; // must allow eth_getLogs by topic without an address filter
  logRange: number; // max blocks per eth_getLogs on logRpc
  stateRpcs: Endpoint[]; // receipts, storage, calls (must serve past blocks = archive)
  explorer: string;
  blockTimeSec: number;
  confirmations: number; // blocks to stay behind the tip
  // First block with Cancun rules (EIP-6780: SELFDESTRUCT removes code only in the tx that created the contract), found
  // on-chain as the first header with blobGasUsed. From here on, a contract's code never changes once it exists.
  codeFixedFromBlock: number;
  llamaPrefix: string; // DeFiLlama coins API chain prefix
  safeSingletons: Address[]; // slot 0 of a genuine Safe proxy
  batchingContracts: Address[]; // Safe's own MultiSend / MultiSendCallOnly (allowed delegatecall targets)
  proxyCodeHashes: Hex[]; // keccak of genuine Safe proxy runtime code
  // Safe's own upgrade contracts. A delegatecall to one is still flagged (R2, and R3/R5 for what it changes: Gorget
  // requires approval for upgrades), but the incident is labelled "official Safe upgrade" so it isn't read as an attack.
  migrationContracts: Address[];
  // Step 45: tokens that count in full in the dollar totals (liquid: stablecoins, ETH and liquid-staked/wrapped ETH,
  // wrapped BTC, and lending/savings receipts of these). Any other priced token counts at most OTHER_TOKEN_CAP_USD per
  // transfer; the rest is reported apart as "other tokens (notional)". Lower-case addresses → symbol.
  // Built from the tokens actually seen (17 Dec 2026), each checked on-chain (symbol/name/decimals) and on DeFiLlama.
  majorTokens: Record<string, string>;
};

/** Step 45: the most one transfer of a non-major token adds to the headline dollar totals. */
export const OTHER_TOKEN_CAP_USD = 1_000_000;

export const BASE: ChainConfig = {
  key: "base",
  chainId: 8453,
  name: "Base",
  // Measured 11 Dec 2026: only dRPC's free endpoint serves eth_getLogs by topic without an address (max 100 blocks;
  // mainnet.base.org → 429, publicnode → needs an address, 1rpc → 50 blocks, meowrpc → unsupported). dRPC's public
  // limit is tight, so it is used for logs only. mainnet.base.org and publicnode: archive reads + batches of 10 OK,
  // 4 requests/s sustained without errors.
  logRpc: { url: process.env.TRACKER_BASE_LOG_RPC ?? "https://base.drpc.org", batchSize: 1, minGapMs: 1000 },
  logRange: 100,
  stateRpcs: [
    { url: "https://mainnet.base.org", batchSize: 10, minGapMs: 300 },
    { url: "https://base-rpc.publicnode.com", batchSize: 10, minGapMs: 300 },
  ],
  explorer: "https://basescan.org",
  blockTimeSec: 0.2,
  confirmations: 10,
  codeFixedFromBlock: 11_792_527, // Ecotone, 14 Mar 2024 (block 11,792,526 has no blobGasUsed); checked 13 Dec 2026
  llamaPrefix: "base",
  majorTokens: {
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
    "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42": "EURC",
    "0x4200000000000000000000000000000000000006": "WETH",
    "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": "cbBTC",
    "0x7bfa7c4f149e7415b73bdedfe609237e29cbf34a": "sparkUSDC",
  },
  safeSingletons: [
    "0x3E5c63644E683549055b9Be8653de26E0B4CD36E", // v1.3.0 GnosisSafeL2 canonical
    "0xfb1bffC9d739B8D520DaF37dF666da4C687191EA", // v1.3.0 GnosisSafeL2 eip155
    "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552", // v1.3.0 GnosisSafe canonical
    "0x69f4D1788e39c87893C980c06EdF4b7f686e2938", // v1.3.0 GnosisSafe eip155
    "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762", // v1.4.1 SafeL2
    "0x41675C099F32341bf84BFc5382aF534df5C7461a", // v1.4.1 Safe
    "0xEdd160fEBBD92E350D4D398fb636302fccd67C7e", // v1.5.0 SafeL2
    "0xFf51A5898e281Db6DfC7855790607438dF2ca44b", // v1.5.0 Safe
  ],
  batchingContracts: [
    "0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761", // v1.3.0 MultiSend canonical
    "0x998739BFdAAdde7C933B942a68053933098f9EDa", // v1.3.0 MultiSend eip155
    "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D", // v1.3.0 MultiSendCallOnly canonical
    "0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B", // v1.3.0 MultiSendCallOnly eip155
    "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526", // v1.4.1 MultiSend
    "0x9641d764fc13c8B624c04430C7356C1C7C8102e2", // v1.4.1 MultiSendCallOnly
    "0x218543288004CD07832472D464648173c77D7eB7", // v1.5.0 MultiSend
    "0xA83c336B20401Af773B6219BA5027174338D1836", // v1.5.0 MultiSendCallOnly
  ],
  proxyCodeHashes: [
    "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f", // 123-byte proxy (v1.5.0 factory)
    "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000", // 171-byte proxy (v1.3.0 factory)
    "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c", // 171-byte proxy (v1.4.1 factory 0x4e1D…ec67)
  ],
  // safe-deployments (main, 12 Dec 2026), listed for 8453; code hash on Base (publicnode eth_getProof) = the listed codeHash.
  migrationContracts: [
    "0x526643F69b81B008F46d95CD5ced5eC0edFFDaC6", // v1.4.1 SafeMigration
    "0xfF83F6335d8930cBad1c0D439A841f01888D9f69", // v1.4.1 SafeToL2Migration
    "0x6439e7ABD8Bb915A5263094784C5CF561c4172AC", // v1.5.0 SafeMigration
  ],
};

// Step 38d (13 Dec 2026). Addresses: safe-deployments main @ 1f94f2c, networkAddresses["1"]; every code hash checked
// on Ethereum (eth_getCode + keccak = listed codeHash, 52/52). Proxy code hashes: runtime code each official factory
// deploys (its proxyCreationCode() run as a creation with eth_call); v1.3.0/v1.4.1/v1.5.0 equal Base's.
// v1.0.0 is left out: it emits no ExecutionSuccess, so its executions can't be found from logs.
export const ETHEREUM: ChainConfig = {
  key: "ethereum",
  chainId: 1,
  name: "Ethereum",
  // Measured 26 Dec 2026 (Step 50a): rpc.flashbots.net now refuses topic-only eth_getLogs over 50 blocks ("block range
  // greater than 50 max for filters without an address"); 50 blocks works. So logRange is 50 (about 10 min of chain).
  // Measured 13 Dec 2026: rpc.flashbots.net serves topic-only eth_getLogs up to 2,000 blocks (with blockTimestamp),
  // archive reads, and batches of up to 5 at ~3.8 reads/s sustained. drpc: 100-block logs, batches ≤3, rate-limited;
  // publicnode: no archive. A keyed RPC can be supplied via env (never committed).
  logRpc: { url: process.env.TRACKER_ETHEREUM_LOG_RPC ?? "https://rpc.flashbots.net", batchSize: 1, minGapMs: 1500 },
  logRange: 50,
  // State reads: flashbots refuses eth_call (needed for balances / totalSupply) and throttles bursts, so with no key
  // a run fails closed. Alchemy free key (tested 13 Dec 2026): archive eth_call/getCode/getStorageAt, batches of 10,
  // 30/30 batches in 8 s. Its free eth_getLogs is limited to 10 blocks, so logs stay on flashbots.
  stateRpcs: [
    process.env.TRACKER_ETHEREUM_STATE_RPC ? { url: process.env.TRACKER_ETHEREUM_STATE_RPC, batchSize: 3, minGapMs: 2000 }
      : alchemyKey ? { url: `https://eth-mainnet.g.alchemy.com/v2/${alchemyKey}`, batchSize: 10, minGapMs: 250 }
      : { url: "https://rpc.flashbots.net", batchSize: 3, minGapMs: 2000 },
  ],
  explorer: "https://etherscan.io",
  blockTimeSec: 12,
  confirmations: 64,
  codeFixedFromBlock: 19_426_587, // Cancun, 13 Mar 2024 (block 19,426,586 has no blobGasUsed); checked 13 Dec 2026
  llamaPrefix: "ethereum",
  safeSingletons: [
    "0x34CfAC646f301356fAa8B21e94227e3583Fe3F5F", // v1.1.1 GnosisSafe (no fallback-handler event; see rules R5)
    "0x6851D6fDFAfD08c0295C392436245E5bc78B0185", // v1.2.0 GnosisSafe (same)
    "0x3E5c63644E683549055b9Be8653de26E0B4CD36E", // v1.3.0 GnosisSafeL2 canonical
    "0xfb1bffC9d739B8D520DaF37dF666da4C687191EA", // v1.3.0 GnosisSafeL2 eip155
    "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552", // v1.3.0 GnosisSafe canonical
    "0x69f4D1788e39c87893C980c06EdF4b7f686e2938", // v1.3.0 GnosisSafe eip155
    "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762", // v1.4.1 SafeL2
    "0x41675C099F32341bf84BFc5382aF534df5C7461a", // v1.4.1 Safe
    "0xEdd160fEBBD92E350D4D398fb636302fccd67C7e", // v1.5.0 SafeL2
    "0xFf51A5898e281Db6DfC7855790607438dF2ca44b", // v1.5.0 Safe
  ],
  batchingContracts: [
    "0x8D29bE29923b68abfDD21e541b9374737B49cdAD", // v1.1.1 MultiSend (same packed format, checked in source)
    "0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761", // v1.3.0 MultiSend canonical
    "0x998739BFdAAdde7C933B942a68053933098f9EDa", // v1.3.0 MultiSend eip155
    "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D", // v1.3.0 MultiSendCallOnly canonical
    "0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B", // v1.3.0 MultiSendCallOnly eip155
    "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526", // v1.4.1 MultiSend
    "0x9641d764fc13c8B624c04430C7356C1C7C8102e2", // v1.4.1 MultiSendCallOnly
    "0x218543288004CD07832472D464648173c77D7eB7", // v1.5.0 MultiSend
    "0xA83c336B20401Af773B6219BA5027174338D1836", // v1.5.0 MultiSendCallOnly
  ],
  proxyCodeHashes: [
    "0xaea7d4252f6245f301e540cfbee27d3a88de543af8e49c5c62405d5499fab7e5", // 170-byte proxy (v1.1.1 factory 0x76E2…1F9B)
    "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000", // 171-byte proxy (v1.3.0 factories)
    "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c", // 171-byte proxy (v1.4.1 factory)
    "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f", // 123-byte proxy (v1.5.0 factory)
  ],
  migrationContracts: [
    "0x526643F69b81B008F46d95CD5ced5eC0edFFDaC6", // v1.4.1 SafeMigration
    "0xfF83F6335d8930cBad1c0D439A841f01888D9f69", // v1.4.1 SafeToL2Migration
    "0x6439e7ABD8Bb915A5263094784C5CF561c4172AC", // v1.5.0 SafeMigration
  ],
  majorTokens: {
    "0xdac17f958d2ee523a2206206994597c13d831ec7": "USDT",
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC",
    "0xdc035d45d973e3ec169d2276ddab16f1e407384f": "USDS",
    "0x9d39a5de30e57443bff2a8307a4256c8797a3497": "sUSDe",
    "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "WETH",
    "0xae7ab96520de3a18e5e111b5eaab095312d7fe84": "stETH",
    "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0": "wstETH",
    "0x35fa164735182de50811e8e2e824cfb9b6118ac2": "eETH",
    "0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee": "weETH",
    "0xa1290d69c65a6fe4df752f95823fae25cb99e5a7": "rsETH",
    "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": "WBTC",
    "0x23878914efe38d27c4d67ab83ed1b93a74d4086a": "aEthUSDT",
    "0x98c23e9d8f34fefb1b7bd6a91b7ff122f4e16f5c": "aEthUSDC",
    "0x4d5f47fa6a74757f35c14fd3a6ef8e3c9bc514e8": "aEthWETH",
    "0x0b925ed163218f6662a35e0f0371ac234f9e9371": "aEthwstETH",
    "0xbdfa7b7893081b35fb54027489e2bc7a38275129": "aEthweETH",
    "0xe2e7a17dff93280dec073c995595155283e3c372": "spUSDT",
    "0x12b54025c112aa61face2cdb7118740875a566e9": "spwstETH",
  },
};

export const CHAINS: Record<string, ChainConfig> = { base: BASE, ethereum: ETHEREUM };

export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

export const TOPIC = {
  SafeMultiSigTransaction: "0x66753cd2356569ee081232e3be8909b950e0a76c1f8460c3a5e3c2be32b11bed",
  ExecutionSuccess: "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e",
  ExecutionFailure: "0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23",
  // Step 38f (14 Dec 2026): from safe-smart-account v1.1.1–v1.5.0 ModuleManager / (Gnosis)SafeL2, topics recomputed.
  ExecutionFromModuleSuccess: "0x6895c13664aa4f67288b25d7a21d7aaa34916e355fb9b6fae0a139a9085becb8", // (address indexed module)
  ExecutionFromModuleFailure: "0xacd2c8702804128fdb0db2bb49f6d127dd0181c13fd45dbfe16de0930e2bd375",
  SafeModuleTransaction: "0xb648d3644f584ed1c2232d53c46d87e693586486ad0d1175f8656013110b714e", // L2 only: (module, to, value, data, operation)
  AddedOwner: "0x9465fa0c962cc76958e6373a993326400c1c94f8be2fe3a952adfa7f60b2ea26",
  RemovedOwner: "0xf8d49fc529812e9a7c5c50e69c20f0dccc0db8fa95c98bc58cc9a4f1c1299eaf",
  ChangedThreshold: "0x610f7ff2b304ae8903c3de74c60c6ab1f7d6226b3f52c5161905bb5ad4039c93",
  EnabledModule: "0xecdf3a3effea5783a3c4c2140e677577666428d44ed9d474a0b3a4c9943f8440",
  DisabledModule: "0xaab4fa2b463f581b2b32cb3b7e3b704b9ce37cc209b5fb4d77e593ace4054276",
  ChangedGuard: "0x1151116914515bc0891ff9047a6cb32cf902546f83066499bcf8ba33d2353fa2",
  ChangedModuleGuard: "0xcd1966d6be16bc0c030cc741a06c6e0efaf8d00de2c8b6a9e11827e125de8bb8",
  ChangedFallbackHandler: "0x5ac6c46c93c8d0e53714ba3b53db3e7c046da994313d7ed0d192028bc7c228b0",
  Transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  Approval: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925", // ERC-20 (3 topics) and ERC-721 (4 topics)
  ApprovalForAll: "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31", // ApprovalForAll(address,address,bool); keccak checked in tests
} as const satisfies Record<string, Hex>;

export const SEL = {
  approve: "0x095ea7b3", // approve(address,uint256)
  increaseAllowance: "0x39509351", // increaseAllowance(address,uint256)
  setApprovalForAll: "0xa22cb465", // setApprovalForAll(address,bool)
  permit2Approve: "0x87517c45", // Permit2 approve(address,address,uint160,uint48)
  multiSend: "0x8d80ff0a", // multiSend(bytes)
  execTransaction: "0x6a761202", // execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes), recomputed with viem 12 Dec 2026
  setFallbackHandler: "0xf08a0323", // setFallbackHandler(address), recomputed with viem 13 Dec 2026 (checked in tests)
  totalSupply: "0x18160ddd",
  getModulesPaginated: "0xcc2f8452", // getModulesPaginated(address,uint256), v1.1.1–v1.5.0 (Step 38f)
  balanceOf: "0x70a08231",
  decimals: "0x313ce567",
} as const;

/** Which Safe events mean which rule (R4 owners/threshold, R5 modules/guards/fallback handler). */
export const CONFIG_EVENTS: Record<string, { rule: "R4" | "R5"; what: string }> = {
  [TOPIC.AddedOwner]: { rule: "R4", what: "owner added" },
  [TOPIC.RemovedOwner]: { rule: "R4", what: "owner removed" },
  [TOPIC.ChangedThreshold]: { rule: "R4", what: "signature threshold changed" },
  [TOPIC.EnabledModule]: { rule: "R5", what: "module enabled" },
  [TOPIC.DisabledModule]: { rule: "R5", what: "module disabled" },
  [TOPIC.ChangedGuard]: { rule: "R5", what: "guard changed" },
  [TOPIC.ChangedModuleGuard]: { rule: "R5", what: "module guard changed" },
  [TOPIC.ChangedFallbackHandler]: { rule: "R5", what: "fallback handler changed" },
};

export const MAX_UINT160 = (1n << 160n) - 1n;