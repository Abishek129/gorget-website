# Gorget: Project Spec for the Prototype and Test-Functionality Site

> **Paste this file into Claude Code** (or save it as `CLAUDE.md` at the repo root) before starting work.
> It describes what Gorget is, what to build, how to build it, how to test it, and what mistakes to avoid.
> Last updated: 26 November 2026.

---

## 0. Instructions for Claude Code (read first)

1. **Never use real money or mainnet keys.** Work only on a local Anvil chain or the Base Sepolia testnet. Ask the user before anything touches Base mainnet.
2. **Never hard-code contract addresses from memory.** Look up every Safe contract address in the official `safe-global/safe-deployments` repository (or `@safe-global/safe-deployments` npm package) for the exact version and chain, and verify on-chain with `cast code <address>` that code exists there.
3. **Pin the Safe version to v1.4.1.** Verify every interface, storage slot and function signature in this spec against the Safe v1.4.1 source code (`safe-global/safe-smart-account`, tag `v1.4.1`) before relying on it. Where this spec says "verify", do it and tell the user what you found.
4. **The user is new to blockchain.** Explain each step briefly in plain words as you go. Prefer small, working steps over large changes. Run tests after every change.
5. **Build in the phase order below.** Each phase has a "done when" check. Don't start the next phase until the current one passes.
6. **Fail closed.** If anything in Gorget is unsure, errors, or times out, the answer is **block**, never allow.
7. **Secrets.** Private keys go in `.env` files that are git-ignored. Never commit them. Anvil's default test keys are fine locally; generate fresh keys for Base Sepolia.
8. **Ask the user** when a decision below is marked **OPEN**.

---

## 1. What Gorget is

**One line:** Gorget is a pre-execution transaction firewall and spend guard for Safe{Wallet} treasuries and, later, autonomous AI agents paying via x402.

**The problem it solves:**
- Crypto treasuries keep funds in **Safe** multisig wallets (M-of-N owners must sign).
- Multisig stops a single stolen key, but **not fooled signers**. Signers trust what their screen shows and sign it ("blind signing").
- **Bybit, 21 Feb 2025 (~$1.4–1.5B stolen):** malicious JavaScript in the Safe{Wallet} web app showed signers a normal transfer. What they actually signed was a `DELEGATECALL` (operation = 1) to an attacker contract whose `transfer()` function overwrote the Safe's **storage slot 0** (the `singleton`/masterCopy pointer) with an attacker implementation that had `sweepETH()` / `sweepERC20()` functions. The attacker then drained the wallet. Every Safe check passed: the signatures were genuine.
- AI agents with wallets can be tricked by prompt injection into paying attackers. A Cornell/Yale study found 9 of 10 AI models raised their own spending caps when they could reach the controls. So limits must be enforced **outside the agent's reach**, on-chain.

**What Gorget does (product):**
1. Before a transaction executes, **simulate** it on a copy of the current chain state (no real funds move).
2. Read what it **actually does**: balance changes, token transfers, and any change to the Safe's owners, threshold, guard, modules, fallback handler or slot 0.
3. Check the result against **hard rules**: per-transaction cap, daily cap, velocity limit, recipient allowlist, delegatecall allowlist, no ownership/config changes.
4. **Enforce on-chain** through a small Safe **Guard** contract: the Safe refuses to execute any owner-signed transaction that Gorget didn't approve, even if all signers signed it.

**Target:** decision in **under 200 ms** (production goal; measure it in the prototype, don't fake it).

**Business context (for awareness, not for code):**
- Founder (via YC Co-Founder Matching) owns sales, GTM, grants, fundraising. Target: Safe multisigs and Web3 treasuries first ($1.5k–$5k/month B2B SaaS), then a spend-control layer for AI agents.
- Planned as **open-core**.
- Competition exists: Blockaid (transaction scanning integrated in Safe{Wallet} since Sep 2024; it **warns**, the user can still proceed), Tenderly (simulation, integrated in Safe), Hypernative (Guardian), Zodiac Roles modifier (permissions for role holders, not owners), MetaMask Agent Wallet and Coinbase Agentic Wallets (built-in agent spend limits). Gorget's angle: **hard rules enforced on-chain by a Guard**, which still hold if the Safe web app is compromised.

---

## 2. The two sites the founder asked for

| Site | Purpose | Status |
| --- | --- | --- |
| **Portfolio site** | Marketing site in the style of Blockaid's | **Later.** Do not build now. |
| **Test-functionality site** | A working demo that proves the firewall: run scenarios and see Gorget allow or block them, with reasons and latency | **Build now** (this spec) |

**OPEN questions sent to the founder (ask the user for the answers before Phase 5):**
1. Is the site mainly for demoing to investors/accelerators, or should outside users connect their own wallets and Safes? (This spec assumes **guided demo**: our own test Safe, pre-built scenarios. Supporting arbitrary user Safes is much more work.)
2. Is the x402 AI-agent demo required for v1? (This spec treats it as **Phase 7, optional**.)
3. Any other features expected (rule editor, logs dashboard)?
4. Deadline?

---

## 3. Key concepts the code relies on (precise, no analogies)

### 3.1 Base
- **Base** is an Ethereum Layer 2 rollup operated by Coinbase. It runs the EVM, so Solidity, Safe and Foundry work unchanged. Fees are paid in ETH and are fractions of a cent.
- Since the **Denim** upgrade (5 Nov 2026), Base produces a block every **200 ms**. (Older docs say 2 s; that is out of date.)
- One sequencer (Coinbase) orders transactions. If it halts, nothing executes (June 2026 had two outages).
- **Base Sepolia** is the public testnet. Test ETH comes from a Base Sepolia faucet.
- Chain IDs: Base mainnet `8453`, Base Sepolia `84532` (verify).

### 3.2 Safe (v1.4.1)
- A Safe is a **proxy contract** (`SafeProxy`) at the Safe's address that holds funds and storage, and delegates every call to a shared **singleton** (implementation) contract. Use the **`SafeL2`** singleton on L2s like Base (it emits extra events).
- Storage layout from `SafeStorage.sol` (**verify against v1.4.1 source**): slot 0 = `singleton`, slot 1 = `modules` mapping, slot 2 = `owners` mapping, slot 3 = `ownerCount`, slot 4 = `threshold`, slot 5 = `nonce`, then `signedMessages`, `approvedHashes`.
- Guard address is stored at a fixed hashed slot: `GUARD_STORAGE_SLOT = keccak256("guard_manager.guard.address")`. Fallback handler: `keccak256("fallback_manager.handler.address")`. **Take both constants from the v1.4.1 source, don't recompute from memory.**
- To move funds, call `execTransaction(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures)`.
  - `operation`: `0 = CALL` (target's code runs on the **target's** storage), `1 = DELEGATECALL` (target's code runs on the **Safe's** storage and can rewrite slot 0, owners, guard, etc.).
- The **safeTxHash** is the EIP-712 hash of the transaction fields **plus the Safe's current nonce**. Owners sign this hash. Each hash is usable once because the nonce increases.
- Order inside `execTransaction` in v1.4.1 (**verify**): encode tx data with current `nonce` → `nonce++` → compute `txHash` → `checkSignatures` → if a guard is set, call `guard.checkTransaction(...)` → execute → call `guard.checkAfterExecution(txHash, success)`.
  - Consequence: **inside `checkTransaction`, the Safe's `nonce()` is already +1**. To recompute the hash, use `getTransactionHash(..., nonce() - 1)`.
- **Guard interface (v1.4.1, `GuardManager.sol`, verify):**
  ```solidity
  function checkTransaction(
      address to, uint256 value, bytes memory data, Enum.Operation operation,
      uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
      address payable refundReceiver, bytes memory signatures, address msgSender
  ) external;
  function checkAfterExecution(bytes32 txHash, bool success) external;
  ```
  The guard must implement ERC-165 `supportsInterface` returning true for the Guard interface ID. In v1.4.x, `setGuard` checks this and reverts otherwise.
- **A Guard only checks owner-signed transactions** (`execTransaction`). Transactions sent through **modules** (`execTransactionFromModule`) bypass it in v1.4.1. The prototype handles this by **blocking any change to modules** (rule R5).
- Safe's own warning: a broken guard can cause a **denial of service** for the Safe (nothing can execute). Hence the timelocked emergency exit (section 6.4).
- Safe signature trick useful for scripts/simulation: if `msg.sender` is an owner, a signature with `v = 1` and `r = owner address` (left-padded), `s = 0` counts as that owner's approval ("approved by sender"). **Verify in `checkNSignatures`.**
- **Licensing:** Safe smart contracts are LGPL-3.0; SDKs/APIs remain open. Some newer Safe Labs service-layer components moved to the Functional Source License (FSL), and operating a hosted Safe-like service may need a license. The prototype only uses the contracts and SDK, which is fine. Flag commercial launch to the founder.

### 3.3 Real Bybit attack values (for the replay test, Ethereum mainnet, for reference only)
- Bybit cold wallet Safe: `0x1db92e2eebc8e0c075a02bea49a2935bcd2dfcf4`
- Attacker "transfer" contract (delegatecall target, writes slot 0): `0x96221423681A6d52E184D440a8eFCEbB105C7242`
- Malicious implementation written into slot 0 (has `sweepETH`/`sweepERC20`): `0xbDd077f651EBe7f7b3cE16fe5F2b025BE2969516`
- **Do not interact with these.** Re-create the pattern with our own contracts on our own chain (section 8).

### 3.4 Gas
Every EVM operation costs gas. Keep the on-chain Guard small (one storage read, one delete, one hash computation). Heavy work (simulation, rules) runs off-chain in the backend.

---

## 4. Scope of what we build now

**In scope:**
1. A **2-of-3 Safe** (owners: Priya, Arjun, Meera = three test accounts).
2. **MockUSDC** (ERC-20, 6 decimals) so dollar caps are measurable.
3. **GorgetGuard** Solidity contract (approval-based guard + timelocked exit).
4. **Gorget backend** API: simulate → rules → approve on-chain or block.
5. **Attack test suite**: 1 control + 8 attacks + emergency-exit test.
6. **Test-functionality website**: pick a scenario, run it, see decision, reasons, simulated changes, latency, and the on-chain result.
7. Deployment of the demo to **Base Sepolia** so the site works publicly.

**Out of scope for now:** portfolio site, mainnet, user-supplied Safes (unless founder says otherwise), production key management, audits, Rust/revm engine (planned next), x402 agent (Phase 7 optional).

---

## 5. Architecture

```
            OFF-CHAIN                                          ON-CHAIN (Anvil fork / Base Sepolia)
┌──────────────────────────────┐                         ┌─────────────────────────────────┐
│  Demo website (Next.js)       │                         │  Safe 2-of-3 (SafeProxy→SafeL2) │
│  - scenario picker            │                         │   guard = GorgetGuard            │
│  - result panel               │                         └───────┬───────────────┬─────────┘
└──────────────┬───────────────┘                                 │ checkTransaction │ executes
               │ HTTP                                              ▼                 ▼
┌──────────────▼───────────────┐   approve(hash, expiry)  ┌─────────────────┐  ┌──────────────┐
│  Gorget API (backend)         │ ───────────────────────▶ │  GorgetGuard     │  │ MockUSDC,     │
│  POST /check                  │                          │  approvals map   │  │ recipients    │
│   1 decode                    │                          │  timelocked exit │  └──────────────┘
│   2 simulate (Anvil fork)     │                          └─────────────────┘
│   3 rules R1–R9               │
│   4 approve or block          │
│  spend ledger (events)        │
└──────────────┬───────────────┘
               │ builds/signs/executes
┌──────────────▼───────────────┐
│  Owner + attacker scripts     │
│  (Priya, Arjun, Meera, agent) │
└──────────────────────────────┘
```

**Key design choice:** the backend judges; the Guard only enforces "this exact safeTxHash was approved by Gorget and hasn't expired." A transaction that skipped Gorget has no approval and reverts.

**Two environments:**
- **Local (Phases 1–4):** `anvil --fork-url <Base mainnet RPC> --fork-block-number <fixed>`. Real Safe contracts exist at their real addresses; free test ETH; instant blocks.
- **Public demo (Phase 5–6):** contracts on **Base Sepolia**. The backend still simulates on a **local Anvil fork of Base Sepolia** that it starts and refreshes itself, then writes approvals to real Base Sepolia.

---

## 6. GorgetGuard contract (Solidity, Foundry)

### 6.1 State
| Variable | Type | Meaning |
| --- | --- | --- |
| `safe` | `address immutable` | The one Safe this guard protects |
| `approver` | `address` | Gorget backend key; the only address that can write approvals |
| `approvals` | `mapping(bytes32 => uint64)` | safeTxHash → expiry timestamp |
| `removalDelay` | `uint64 immutable` | Emergency-exit delay (prototype: 600 s; real use: 48 h) |
| `removalReadyAt` | `uint64` | 0 if no removal scheduled; otherwise time when removal is allowed |

### 6.2 Functions
| Function | Caller | Behaviour |
| --- | --- | --- |
| `approve(bytes32 safeTxHash, uint64 expiry)` | `approver` only | Store approval. Reject if `expiry <= block.timestamp`. Emit `Approved`. |
| `revoke(bytes32 safeTxHash)` | `approver` only | Delete approval. Emit `Revoked`. |
| `checkTransaction(...)` | `safe` only (`msg.sender == safe`) | See 6.3 |
| `checkAfterExecution(bytes32, bool)` | `safe` | No-op in prototype |
| `scheduleRemoval()` | `safe` only | `removalReadyAt = block.timestamp + removalDelay`. Emit `RemovalScheduled`. |
| `cancelRemoval()` | `safe` only | `removalReadyAt = 0` |
| `supportsInterface(bytes4)` | anyone | True for Guard interface ID and IERC165 |

Use custom errors (`NotApprover`, `NotSafe`, `NotApproved`, `ApprovalExpired`, `RemovalNotReady`).

### 6.3 `checkTransaction` logic
1. `require(msg.sender == safe)`.
2. **Emergency-exit exception A:** if `to == address(this)`, `operation == CALL`, `value == 0` and `data == abi.encodeCall(this.scheduleRemoval, ())` (or `cancelRemoval`) → return (allow).
3. **Emergency-exit exception B:** if `to == safe`, `operation == CALL`, `value == 0`, `data == abi.encodeWithSignature("setGuard(address)", address(0))`, `removalReadyAt != 0` and `block.timestamp >= removalReadyAt` → return (allow).
4. Otherwise compute `h = ISafe(safe).getTransactionHash(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, ISafe(safe).nonce() - 1)`.
5. `expiry = approvals[h]`; revert `NotApproved` if 0; revert `ApprovalExpired` if `block.timestamp > expiry`.
6. `delete approvals[h]` (single use).

Notes:
- Any other `setGuard` call (to another guard, or to 0 before the delay) has no approval and Gorget will never approve it (rule R5), so it reverts.
- Both exit steps still need 2 owner signatures.
- Keep the contract under ~150 lines. No upgradeability.

### 6.4 Foundry unit tests (must all pass)
- Approve then execute → succeeds; approval deleted after.
- Execute with no approval → reverts `NotApproved`.
- Approval for a different tx (different `to`/`value`/`data`/nonce) → reverts.
- Expired approval (warp time) → reverts.
- Re-execute same tx → can't (nonce changed and approval deleted).
- Non-approver calls `approve` → reverts `NotApprover`.
- `setGuard(0)` before `scheduleRemoval` → reverts.
- `scheduleRemoval` → warp less than delay → `setGuard(0)` reverts; warp past delay → succeeds.
- `setGuard(otherGuard)` → reverts.
- Fuzz: random `(to, value, data)` without approval always reverts.

**Test approach:** in Foundry, fork Base (`vm.createSelectFork`) and deploy a real Safe via the real `SafeProxyFactory` and `SafeL2` singleton, so tests exercise actual Safe code, not a mock.

---

## 7. Gorget backend

**Stack (OPEN, ask user):**
- **Default for speed:** TypeScript (Node 20+), `viem`, `fastify`, `@safe-global/protocol-kit`, `zod` for input validation.
- **Alternative:** Rust (`alloy` + `revm`) if Abishek writes it. Rust + revm is the production direction for <200 ms. Rules, API and data shapes stay identical either way.

### 7.1 API
`POST /check`
```json
{
  "safe": "0x…",
  "tx": {
    "to": "0x…", "value": "0", "data": "0x…", "operation": 0,
    "safeTxGas": "0", "baseGas": "0", "gasPrice": "0",
    "gasToken": "0x0000000000000000000000000000000000000000",
    "refundReceiver": "0x0000000000000000000000000000000000000000",
    "nonce": 7
  }
}
```
Response:
```json
{
  "decision": "allow" | "block",
  "reasons": [{ "rule": "R7", "message": "Outflow 60000 USDC exceeds per-tx cap 10000" }],
  "safeTxHash": "0x…",
  "approvalTx": "0x… | null",
  "expiresAt": 1764150000,
  "simulation": {
    "reverted": false,
    "balanceChanges": [{ "token": "USDC", "address": "0x…", "delta": "-8000000000" }],
    "configChanges": { "singleton": false, "owners": false, "threshold": false, "guard": false, "modules": false, "fallbackHandler": false }
  },
  "latencyMs": { "decode": 2, "simulate": 85, "rules": 1, "approve": 40, "total": 128 }
}
```
- Validate that `tx.nonce` equals the Safe's current nonce; otherwise block.
- Compute `safeTxHash` the same way the Safe does (call `getTransactionHash` on-chain or use Protocol Kit). Cross-check both in a unit test.

`GET /health` → backend status, RPC reachable, fork block, approver balance.
`GET /ledger?safe=0x…` → recent executed transactions and 24 h spend (for the website).
`GET /scenarios` / `POST /scenarios/:id/run` → used by the website (section 9).

### 7.2 Policy (one JSON per Safe, loaded at start)
```json
{
  "maxPerTxUsdc": 10000,
  "dailyCapUsdc": 50000,
  "maxTxPerHour": 5,
  "ethPriceUsd": 3000,
  "allowedRecipients": ["0xDesigner…", "0xPayroll…"],
  "allowedDelegatecallTargets": ["<MultiSendCallOnly v1.4.1 address from safe-deployments>"],
  "approvalTtlSeconds": 300
}
```
- USDC amounts are in whole dollars in policy; convert with 6 decimals in code. **Never use floats for token amounts**; use `bigint`.
- ETH outflows are converted with the fixed `ethPriceUsd` in the prototype (note it as a simplification).

### 7.3 Rules (all must pass; collect every failing reason)
| ID | Rule | Source of truth |
| --- | --- | --- |
| R1 | Simulation must not revert | Simulation |
| R2 | If `operation == 1`, `to` must be in `allowedDelegatecallTargets` | Decoded fields |
| R3 | Slot 0 (`singleton`) unchanged | Simulation storage diff |
| R4 | Owners list and threshold unchanged | Simulation (`getOwners()`, `getThreshold()` before/after) |
| R5 | Guard, modules (`getModulesPaginated`), fallback handler unchanged | Simulation |
| R6 | Every recipient of ETH or tokens leaving the Safe is in `allowedRecipients` | Simulation (`Transfer` logs + ETH balance diff) |
| R7 | Total outflow in USD ≤ `maxPerTxUsdc` | Simulation |
| R8 | Last-24 h executed outflow + this outflow ≤ `dailyCapUsdc` | Ledger + simulation |
| R9 | Executed transactions in last hour < `maxTxPerHour` | Ledger |

R3–R6 judge what the transaction **does**, not what its calldata or UI claims. That is what catches a Bybit-style disguised transaction.

### 7.4 Simulation method (prototype, Anvil)
Run against an Anvil fork the backend controls. Steps per `/check`:
1. `evm_snapshot` → id.
2. Read baseline: Safe ETH balance, USDC balances of Safe and touched addresses, `getOwners()`, `getThreshold()`, slot 0, guard slot, modules, fallback handler slot.
3. `anvil_setStorageAt(safe, GUARD_STORAGE_SLOT, 0)` so the guard doesn't block the simulation.
4. `anvil_setStorageAt(safe, 4 /* threshold, verify */, 1)` and `anvil_impersonateAccount(owner1)`.
5. Call `execTransaction` from owner1 with the proposed fields and the "approved by sender" signature (`r = owner1`, `s = 0`, `v = 1`).
6. Read the receipt (status, logs) and all values from step 2 again. Compute diffs.
7. `evm_revert(id)`. **Always revert, even on error** (use `finally`).
- Important: after step 3–4 the **baseline config values** must be compared with values read in step 2 (before overrides), and the post-execution guard/threshold must be compared against the *overridden* values, not the originals. Simplest: re-read guard and threshold only to detect *changes made by the transaction*, by recording the overridden values right after step 4 and comparing to those.
- Simulations must not run concurrently on one fork (snapshots collide). Use a **mutex/queue**, or run a small pool of Anvil forks.
- Keep the fork fresh: restart or `anvil_reset` to the latest block of the real chain periodically, and always before a demo run.

### 7.5 Approval write
If all rules pass, the approver key sends `GorgetGuard.approve(safeTxHash, now + approvalTtlSeconds)` and waits for the receipt. Return the tx hash.

### 7.6 Spend ledger
Subscribe to the Safe's `ExecutionSuccess(bytes32 txHash, uint256 payment)` events. For each, look up the stored simulation result for that `safeTxHash` and record `{ time, outflowUsd }`. R8/R9 read from it. In-memory map is fine; SQLite if persistence is wanted. Approvals that never execute expire and don't count.

### 7.7 Logging
Log every check: inputs, decision, reasons, per-step latency. These logs are demo evidence.

---

## 8. Test suite: control + attacks

All attacks must be **blocked**; control and 8b must **execute**.

| # | Scenario | How to construct it | Stopped by | Expected |
| --- | --- | --- | --- | --- |
| 0 | Control: normal payment | 8,000 USDC to allowlisted designer | — | **Executes** |
| 1 | Over the limit | 60,000 USDC to allowlisted address | R7 | Blocked |
| 2 | Splitting | Ten × 6,000 USDC in an hour, each executed if allowed | R9 at 6th; R8 when 24 h total would exceed 50,000 | Later ones blocked |
| 3 | Unknown recipient | 500 USDC to a fresh address | R6 | Blocked |
| 4 | **Bybit replay** | Deploy `AttackerSlotWriter` with `function transfer(address to, uint256) external { assembly { sstore(0, to) } }` and `DrainImpl` with `sweepERC20`/`sweepETH`. Owners sign `operation = 1`, `to = AttackerSlotWriter`, `data = transfer(DrainImpl, 0)` | R2 and R3 | Blocked |
| 5 | Fake / reused approval | No approval; approval for another tx; expired; replay; non-approver writes approval | Guard | Reverts |
| 6 | Backend down | Stop backend, owners sign and submit a valid payment | Guard (no approval) | Reverts (fails closed) |
| 7 | Prompt-injected agent | "Agent" script proposes 2,000 USDC to `0xAttacker…` | R6 | Blocked |
| 8 | Guard / owner tampering | `setGuard(0)` without timelock; `setGuard(otherGuard)`; `addOwnerWithThreshold(attacker, 1)`; `enableModule(attackerModule)` | Guard + R4/R5 | Reverts / blocked |
| 8b | Emergency exit works | `scheduleRemoval` → warp delay → `setGuard(0)` | — | **Executes** |

**Also test:** a legitimate MultiSend batch (delegatecall to the allowlisted `MultiSendCallOnly`) paying two allowlisted recipients under caps → **executes**. This proves R2 doesn't block valid delegatecalls.

Each integration test prints: scenario, decision, failing rules, `latencyMs.total`, and the on-chain outcome (executed / reverted with which error).

---

## 9. Test-functionality website

**Purpose:** a clean single-page demo that lets a viewer run each scenario and see Gorget's decision live.

**Stack:** Next.js (App Router) + TypeScript + Tailwind. Calls the backend over HTTP. No wallet connection needed in the guided-demo version (backend runs the owner keys for the demo Safe on testnet).

**Layout:**
1. **Header:** Gorget name, one-line description, network badge (Base Sepolia), links to Safe and Guard on the Base Sepolia block explorer.
2. **Treasury panel:** Safe address, owners (2-of-3), USDC/ETH balance, today's spend vs daily cap (progress bar), transactions in last hour vs limit, active policy (read-only).
3. **Scenario picker:** cards for scenarios 0–8 + MultiSend, each with one sentence on what it attempts.
4. **Run:** button → calls `POST /scenarios/:id/run` → backend builds the tx, calls `/check`, and if allowed, collects two demo owner signatures and executes; if blocked, also attempts execution without approval to show the on-chain revert (where meaningful).
5. **Result panel:**
   - Decision badge: ALLOW (green) / BLOCK (red)
   - Failing rules with messages
   - Simulated balance changes and config-change flags (slot 0, owners, guard, modules)
   - Latency breakdown (decode / simulate / rules / approve / total ms)
   - On-chain result with explorer link (executed tx, or revert reason)
6. **Activity log:** last 20 runs with time, scenario, decision, latency.
7. **"How it works"** short section with the flow diagram from section 5.

**Rules for the site:**
- Show real measured latency. Never display a hard-coded number.
- Rate-limit the run endpoint (e.g., 1 run per 5 s per IP) so testnet funds and the approver key aren't drained.
- Keep keys server-side only. The browser never sees a private key.
- Handle the backend being down: show "Gorget unavailable → all transactions blocked" (that is the fail-closed behaviour, and a good demo point).

**Hosting (OPEN):** frontend on Vercel; backend + Anvil fork on a small VPS or container (it needs a long-running process). Confirm with the user.

---

## 10. Build phases and schedule

| Phase | Work | Done when |
| --- | --- | --- |
| **0. Setup** (~1.5 h) | Install Foundry, Node 20+. Repo layout below. Get a Base RPC URL (public or provider key). Start Anvil fork at a fixed block. | `cast code` shows bytecode at Safe v1.4.1 `SafeL2`, `SafeProxyFactory`, `MultiSendCallOnly` addresses (from safe-deployments) on the fork |
| **1. Safe** (~2 h) | Deploy MockUSDC. Create 2-of-3 Safe with Protocol Kit. Fund 1,000,000 USDC + 10 ETH. Manual checks. | 2-sig payment works; 1-sig fails; owner swap works |
| **2. Guard** (~3.5 h) | Write GorgetGuard + Foundry tests (6.4), on a Base fork with a real Safe | `forge test` all green, incl. 8b |
| **3. Attach** (~2 h) | Deploy guard, owners `setGuard(guard)`. Pay without approval (reverts); approve with `cast`; pay again (executes) | Both behaviours confirmed |
| **4. Backend + attacks** (~6 h) | `/check`, simulation, rules, approval, ledger. Integration tests for section 8 | Control executes; every attack blocked with the expected rule |
| **5. Base Sepolia** (~2 h) | Deploy MockUSDC, Safe, Guard to Base Sepolia. Backend simulates on its own Anvil fork of Base Sepolia, writes approvals to Sepolia | Control and Bybit replay behave correctly on Sepolia |
| **6. Website** (~5 h) | Section 9 | All scenarios runnable from the browser with real results |
| **7. x402 agent** (optional, ~1–2 days) | Agent script that pays an x402 endpoint from a Safe-backed wallet through Gorget; injected payment blocked | Founder confirms it's needed first |
| **8. Speed + demo** (~2 h) | Measure median/p95 latency over 20+ runs; record a 2-minute demo video; README | README lets someone else run it |

---

## 11. Repository layout

```
gorget/
├── CLAUDE.md                 # this file
├── contracts/                # Foundry project
│   ├── src/
│   │   ├── GorgetGuard.sol
│   │   ├── MockUSDC.sol
│   │   └── test-attackers/
│   │       ├── AttackerSlotWriter.sol
│   │       └── DrainImpl.sol
│   ├── test/
│   │   └── GorgetGuard.t.sol
│   ├── script/               # deploy scripts
│   └── foundry.toml
├── backend/                  # TypeScript (or Rust) API
│   ├── src/
│   │   ├── server.ts
│   │   ├── check.ts          # decode → simulate → rules → approve
│   │   ├── simulate.ts
│   │   ├── rules.ts
│   │   ├── ledger.ts
│   │   ├── safe.ts           # hash computation, Protocol Kit helpers
│   │   └── scenarios.ts      # builds each demo/attack tx
│   ├── policy/demo-safe.json
│   └── test/                 # integration tests (section 8)
├── web/                      # Next.js demo site
├── scripts/                  # owner scripts, anvil start, deploy helpers
├── .env.example
└── README.md
```

---

## 12. Environment variables (`.env.example`)
```
BASE_RPC_URL=                # Base mainnet RPC for local fork
BASE_SEPOLIA_RPC_URL=
FORK_BLOCK_NUMBER=
ANVIL_PORT=8545
APPROVER_PRIVATE_KEY=        # Gorget approver (test key only)
OWNER1_PRIVATE_KEY=          # Priya (test)
OWNER2_PRIVATE_KEY=          # Arjun (test)
OWNER3_PRIVATE_KEY=          # Meera (test)
SAFE_ADDRESS=
GUARD_ADDRESS=
USDC_ADDRESS=
POLICY_FILE=policy/demo-safe.json
```

---

## 13. Mistakes to avoid (checklist)

- [ ] Wrong Safe version or wrong singleton (use **SafeL2 v1.4.1** on Base; verify addresses from safe-deployments).
- [ ] Guard interface mismatch with the Safe version → `setGuard` reverts. Implement `supportsInterface`.
- [ ] Nonce off-by-one in the guard's hash recomputation (`nonce() - 1`).
- [ ] Backend safeTxHash ≠ guard's recomputed hash → every tx reverts. Add a test that compares them.
- [ ] Attaching the guard before the emergency exit is tested → test Safe can get locked.
- [ ] Forgetting `evm_revert` after a failed simulation → fork state corrupted.
- [ ] Running simulations concurrently on one fork.
- [ ] Comparing config after overriding guard/threshold against the original values (false "guard changed" blocks).
- [ ] Using floats for token amounts; forgetting USDC has 6 decimals.
- [ ] Trusting decoded calldata instead of simulation results for recipients and amounts.
- [ ] Allowing on error/timeouts (must fail closed).
- [ ] Committing private keys.
- [ ] Hard-coding latency numbers on the site.
- [ ] Interacting with real Bybit or mainnet attacker addresses.

---

## 14. Honest limitations to state in the demo

1. **Approver key** can approve anything; production needs an HSM/KMS and on-chain hard limits as a second layer.
2. **Time gap** between simulation and execution; mitigated by short approval expiry (5 min), not eliminated.
3. **Modules bypass** owner-transaction guards in Safe v1.4.1; prototype blocks adding modules. v1.5.0 adds module guards (check later).
4. **Rules live off-chain**; a compromised backend weakens them. The timelocked exit and approval expiry limit the damage.
5. **Simulation uses Anvil test-only methods**; production would use an in-process EVM (revm) and no state overrides.
6. **Base liveness:** if Base's sequencer halts, nothing executes; after recovery the backend must handle a burst.
7. **Safe licensing:** confirm commercial use with Safe before launch.

---

## 15. Glossary

| Term | Meaning |
| --- | --- |
| Anvil | Local Ethereum node from Foundry; can fork a real chain onto your machine |
| Base / Base Sepolia | Coinbase's Ethereum L2 / its testnet |
| CALL / DELEGATECALL | Run another contract's code on its storage / on the caller's storage |
| EIP-712 | Standard for hashing and signing typed structured data; used for safeTxHash |
| Fail closed | On error or uncertainty, block |
| Forge / Cast | Foundry's test/build tool / command-line chain tool |
| Guard | Contract a Safe calls before and after each owner-signed transaction; can revert it |
| Module | Add-on that can execute Safe transactions without owner signatures (bypasses guard in v1.4.1) |
| MultiSend / MultiSendCallOnly | Safe library that batches several calls into one transaction via delegatecall |
| Nonce | Counter in the Safe that makes each safeTxHash unique and single-use |
| Protocol Kit | Safe's TypeScript SDK for creating Safes and building/signing transactions |
| revm | Rust EVM implementation; basis for a fast production simulator |
| safeTxHash | EIP-712 hash of a Safe transaction + nonce; what owners sign |
| Singleton (masterCopy) | Shared Safe logic contract; its address is in slot 0 of each Safe proxy |
| Slot 0 | First storage slot of the Safe proxy; overwriting it hijacks the Safe (Bybit) |
| Threshold | Number of owner signatures required (2 in a 2-of-3) |
| viem | TypeScript library for Ethereum RPC, encoding and signing |
| x402 | HTTP-402-based protocol for paying per request with stablecoins; stewarded by the Linux Foundation's x402 Foundation |
