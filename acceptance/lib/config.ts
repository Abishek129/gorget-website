// The one demo policy + server settings used by every acceptance test file and the local dev run.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MULTISEND_CALL_ONLY, type Net } from "./localnet.js";

/** Merchant + resource the agent is allowed to buy, at Gorget's own listed prices (token units). */
export const RESOURCE = { weather: "https://weather.example.test/forecast", premium: "https://weather.example.test/premium" };

export function demoPolicy(net: Net, opts: { merchantOrigin?: string } = {}) {
  return {
    maxPerTxUsdc: 10_000, dailyCapUsdc: 50_000, maxTxPerHour: 5, ethPriceUsd: 3000,
    tokens: [
      { symbol: "mUSDC", address: net.usdc, decimals: 6, priceUsd: 1 },
      { symbol: "USDC", address: net.circleUsdc, decimals: 6, priceUsd: 1 },
    ],
    allowedRecipients: [net.who.designer, net.who.payroll, net.agentWallet],
    allowedDelegatecallTargets: [MULTISEND_CALL_ONLY], allowedSpenders: [], approvalTtlSeconds: 300,
    agent: {
      token: net.circleUsdc,
      allowedMerchants: [net.who.merchant],
      merchantPrices: [
        { merchant: net.who.merchant, resource: RESOURCE.weather, amount: "1000000" },  // 1 USDC
        { merchant: net.who.merchant, resource: RESOURCE.premium, amount: "5000000" },  // 5 USDC
      ],
      // Live x402 quotes: Gorget fetches the merchant's 402 itself, ONLY from this origin (SSRF guard).
      ...(opts.merchantOrigin ? { merchantOrigins: [{ merchant: net.who.merchant, origin: opts.merchantOrigin }] } : {}),
      maxPerPaymentUsd: 5, dailyCapUsd: 20, maxPaymentsPerHour: 5, walletTopUpCapUsd: 50,
    },
  };
}

/** Write the policy and return the server's environment (same names for the Rust and TS servers). */
export function serverEnv(net: Net, dataDir: string, opts: { merchantOrigin?: string } = {}): Record<string, string> {
  const policyFile = join(dataDir, "policy.json");
  writeFileSync(policyFile, JSON.stringify(demoPolicy(net, opts), null, 2));
  return {
    REAL_RPC_URL: net.realUrl, SIM_RPC_URL: net.simUrl, SAFE_ADDRESS: net.safe, GUARD_ADDRESS: net.guard,
    APPROVER_PRIVATE_KEY: net.keys.approver, POLICY_FILE: policyFile, LEDGER_START_BLOCK: net.safeDeployBlock.toString(),
    CHECK_LOG: join(dataDir, "checks.log"),
    AGENT_WALLET_ADDRESS: net.agentWallet, GORGET_COSIGNER_PRIVATE_KEY: net.keys.cosigner,
    AGENT_RESERVATIONS_FILE: join(dataDir, "agent-reservations.json"),
  };
}
