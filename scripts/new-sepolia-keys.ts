// Generate FRESH test keys for public Base Sepolia and append them to the repo-root .env (git-ignored).
// Prints ADDRESSES ONLY, never a key. Refuses if any of these settings already exist (never overwrites).
// These are test-network keys for worthless faucet money; Anvil's public keys are never used on Base Sepolia.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { REPO_ROOT } from "./lib/common.js";

const ROLES = [
  ["DEPLOYER_PRIVATE_KEY", "deployer (deploys contracts, pays most gas)"],
  ["OWNER1_PRIVATE_KEY", "Safe owner 1, Priya (submits Safe transactions)"],
  ["OWNER2_PRIVATE_KEY", "Safe owner 2, Arjun"],
  ["OWNER3_PRIVATE_KEY", "Safe owner 3, Meera"],
  ["APPROVER_PRIVATE_KEY", "Gorget treasury approver (writes guard approvals)"],
  ["GORGET_COSIGNER_PRIVATE_KEY", "Gorget agent co-signer (signs only, never sends)"],
  ["AGENT_PRIVATE_KEY", "AI agent's key (signs only, never sends)"],
  ["FACILITATOR_PRIVATE_KEY", "x402 facilitator for the demo (submits settlements)"],
] as const;

const envPath = resolve(REPO_ROOT, ".env");
const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const already = ROLES.filter(([name]) => new RegExp(`^${name}=\\s*\\S`, "m").test(current)).map(([n]) => n);
if (already.length) {
  console.error(`Refusing: .env already has ${already.join(", ")}. Nothing was changed.`);
  process.exit(1);
}
// Belt and braces: the file must be git-ignored before any key goes into it.
try {
  execFileSync("git", ["check-ignore", "-q", envPath], { cwd: REPO_ROOT });
} catch {
  console.error("Refusing: .env is not git-ignored. Nothing was changed.");
  process.exit(1);
}

const lines = ["", `# Base Sepolia TEST keys, generated ${new Date().toISOString().slice(0, 10)} by scripts/new-sepolia-keys.ts. Test money only. Never commit.`];
console.log("Generated fresh Base Sepolia test keys (written to .env, which is git-ignored). Addresses:\n");
for (const [name, role] of ROLES) {
  const key = generatePrivateKey();
  lines.push(`${name}=${key}`);
  console.log(`  ${privateKeyToAccount(key).address}  ${name.replace("_PRIVATE_KEY", "").padEnd(16)} ${role}`);
}
appendFileSync(envPath, (current.endsWith("\n") || current === "" ? "" : "\n") + lines.join("\n") + "\n");
console.log("\nDone. The keys themselves were not printed.");
