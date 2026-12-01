// Chains offered by "Check your Safe". Public RPCs were checked on 1 Dec 2026 (eth_chainId matched, batch requests
// work). Each can be replaced with a provider URL via env SAFE_CHECK_RPC_<chainId> (e.g. SAFE_CHECK_RPC_1=...).
// The server re-checks eth_chainId on every request and refuses on a mismatch.
export type Chain = { id: number; name: string; native: string; testnet?: boolean; explorer: string; rpc: string };

export const CHAINS: Chain[] = [
  { id: 1, name: "Ethereum", native: "ETH", explorer: "https://etherscan.io", rpc: "https://ethereum-rpc.publicnode.com" },
  { id: 8453, name: "Base", native: "ETH", explorer: "https://basescan.org", rpc: "https://mainnet.base.org" },
  { id: 42161, name: "Arbitrum One", native: "ETH", explorer: "https://arbiscan.io", rpc: "https://arb1.arbitrum.io/rpc" },
  { id: 10, name: "OP Mainnet", native: "ETH", explorer: "https://optimistic.etherscan.io", rpc: "https://mainnet.optimism.io" },
  { id: 137, name: "Polygon", native: "POL", explorer: "https://polygonscan.com", rpc: "https://polygon-bor-rpc.publicnode.com" },
  { id: 56, name: "BNB Chain", native: "BNB", explorer: "https://bscscan.com", rpc: "https://bsc-dataseed.bnbchain.org" },
  { id: 100, name: "Gnosis", native: "xDAI", explorer: "https://gnosisscan.io", rpc: "https://rpc.gnosischain.com" },
  { id: 43114, name: "Avalanche", native: "AVAX", explorer: "https://snowtrace.io", rpc: "https://api.avax.network/ext/bc/C/rpc" },
  { id: 84532, name: "Base Sepolia", native: "ETH", testnet: true, explorer: "https://sepolia.basescan.org", rpc: "https://sepolia.base.org" },
  { id: 11155111, name: "Sepolia", native: "ETH", testnet: true, explorer: "https://sepolia.etherscan.io", rpc: "https://ethereum-sepolia-rpc.publicnode.com" },
];

export function chainById(id: number): Chain | undefined {
  return CHAINS.find((c) => c.id === id);
}

export function rpcFor(c: Chain): string {
  return process.env[`SAFE_CHECK_RPC_${c.id}`] || c.rpc;
}
